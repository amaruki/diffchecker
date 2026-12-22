import { WorkbookParseError } from "./limits";

/**
 * Longest incomplete token kept between chunks. Excel allows 32,767 characters per cell, so
 * only damaged or hostile XML gets here; without a bound, rescanning the token is quadratic.
 */
const MAX_PENDING_CHARS = 4 * 1024 * 1024;

const ENTITY = /&(?:(quot|apos|gt|lt|amp)|#(\d+)|#x([\da-f]+));/gi;
/** OOXML escape for characters XML cannot hold, e.g. "_x000D_". */
const OOXML_ESCAPE = /_x([\da-f]{4})_/gi;
const CRLF = /\r\n/g;
const ATTRIBUTE = /([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const NAMED: Record<string, string> = { quot: '"', apos: "'", gt: ">", lt: "<", amp: "&" };

function fromCodePoint(source: string, code: number): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : source;
}

export function decodeXml(text: string): string {
  if (!needsDecoding(text)) return text;
  let out = text;
  if (out.includes("&")) {
    out = out.replace(ENTITY, (source: string, name?: string, dec?: string, hex?: string) => {
      if (name !== undefined) return NAMED[name.toLowerCase()]!;
      return dec !== undefined ? fromCodePoint(source, parseInt(dec, 10)) : fromCodePoint(source, parseInt(hex!, 16));
    });
  }
  if (out.includes("_x")) out = out.replace(OOXML_ESCAPE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return out.includes("\r") ? out.replace(CRLF, "\n") : out;
}

/** True when the text can hold an entity, an "_x" escape or a carriage return. */
function needsDecoding(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 38 /* & */ || c === 95 /* _ */ || c === 13) return true;
  }
  return false;
}

/**
 * A start tag inside the current chunk: `xml.slice(start, end)` is the text between "<" and ">".
 * Tags are passed as positions because slicing millions of <c> tags dominates the parse time.
 */
export interface XmlTag {
  xml: string;
  start: number;
  end: number;
}

/**
 * Call `visit` with the position of each attribute's name and still-encoded value.
 * One pass serves every attribute a caller wants, and only the values it slices allocate.
 */
export function eachAttribute(
  { xml, start, end }: XmlTag,
  visit: (nameStart: number, nameEnd: number, valueStart: number, valueEnd: number) => void,
): void {
  let i = start;
  while (i < end) {
    // To the start of the next attribute name.
    while (i < end && xml.charCodeAt(i) > 32) i++;
    while (i < end && xml.charCodeAt(i) <= 32) i++;
    const nameStart = i;
    while (i < end && xml.charCodeAt(i) !== 61 /* = */ && xml.charCodeAt(i) > 32) i++;
    const nameEnd = i;
    while (i < end && !isQuote(xml.charCodeAt(i))) i++;
    if (i >= end) return;
    const quote = xml.charCodeAt(i);
    const valueStart = ++i;
    while (i < end && xml.charCodeAt(i) !== quote) i++;
    visit(nameStart, nameEnd, valueStart, i);
    i++;
  }
}

/** One unprefixed attribute of a start tag, still encoded. */
export function attribute(tag: XmlTag, name: string): string | undefined {
  let found: string | undefined;
  eachAttribute(tag, (nameStart, nameEnd, valueStart, valueEnd) => {
    if (nameEnd - nameStart === name.length && tag.xml.startsWith(name, nameStart)) found = tag.xml.slice(valueStart, valueEnd);
  });
  return found;
}

const isQuote = (c: number): boolean => c === 34 /* " */ || c === 39; /* ' */

/** Every attribute of a start tag, decoded, under its name as written (including any prefix). */
export function attributes({ xml, start, end }: XmlTag): Map<string, string> {
  return new Map(Array.from(xml.slice(start, end).matchAll(ATTRIBUTE), (m) => [m[1]!, decodeXml(m[2] ?? m[3] ?? "")]));
}

export interface XmlHandler {
  /** `name` has no namespace prefix. `tag` is valid only during the call. Self-closing tags also call `close`. */
  open(name: string, tag: XmlTag): void;
  close(name: string): void;
  /** Decoded character data. One text node can arrive in several calls when it contains CDATA. */
  text(value: string): void;
}

/** End index of the tag that starts at `start`, skipping any ">" inside a quoted attribute value; -1 if incomplete. */
function tagEnd(xml: string, start: number): number {
  let gt = xml.indexOf(">", start);
  let scanned = start;
  let quote = 0;
  while (gt >= 0) {
    for (; scanned < gt; scanned++) {
      const c = xml.charCodeAt(scanned);
      if (quote === 0) {
        if (isQuote(c)) quote = c;
      } else if (c === quote) quote = 0;
    }
    if (quote === 0) return gt;
    gt = xml.indexOf(">", gt + 1);
  }
  return -1;
}

/** Streaming XML tokenizer: `push` chunks in order, then call `end` once. */
export class XmlScanner {
  private pending = "";
  private sawRoot: boolean;

  constructor(
    private readonly part: string,
    private readonly handler: XmlHandler,
    /** Elements that are already open, when the text starts inside the document. */
    private depth = 0,
  ) {
    this.sawRoot = depth > 0;
  }

  push(chunk: string): void {
    const xml = this.pending + chunk;
    const { handler } = this;
    const tag: XmlTag = { xml, start: 0, end: 0 };
    let pos = 0;
    for (;;) {
      const lt = xml.indexOf("<", pos);
      if (lt < 0) break;
      if (lt > pos && this.depth > 0) handler.text(decodeXml(xml.slice(pos, lt)));
      pos = lt;

      const next = xml.charCodeAt(lt + 1);
      if (next === 33 /* ! */ || next === 63 /* ? */) {
        const end = this.skipSpecial(xml, lt);
        if (end < 0) break;
        pos = end;
        continue;
      }
      const closing = next === 47; /* / */
      const gt = closing ? xml.indexOf(">", lt) : tagEnd(xml, lt + 1);
      if (gt < 0) break;
      pos = gt + 1;
      if (closing) {
        this.depth--;
        handler.close(this.localName(xml, lt + 2, gt));
        continue;
      }
      const selfClosing = xml.charCodeAt(gt - 1) === 47;
      const end = selfClosing ? gt - 1 : gt;
      const name = this.localName(xml, lt + 1, end);
      this.sawRoot = true;
      this.depth++;
      tag.start = lt + 1;
      tag.end = end;
      handler.open(name, tag);
      if (selfClosing) {
        this.depth--;
        handler.close(name);
      }
    }
    this.pending = xml.slice(pos);
    if (this.pending.length > MAX_PENDING_CHARS) this.fail("a value is too long");
  }

  /** True when the text so far ends inside a tag, comment or CDATA section. */
  get isInToken(): boolean {
    return this.pending.includes("<");
  }

  /** `openElements` is the number that must still be open, when the text ends inside the document. */
  end(openElements = 0): void {
    if (!this.sawRoot || this.depth !== openElements || this.pending.includes("<")) this.fail("incomplete XML");
  }

  private fail(reason: string): never {
    throw new WorkbookParseError(`The file is corrupted or truncated (${this.part}: ${reason}).`);
  }

  /** Consume a comment, CDATA section, declaration or processing instruction. Returns the index after it, or -1. */
  private skipSpecial(xml: string, lt: number): number {
    if (xml.startsWith("<!--", lt)) return after(xml, "-->", lt + 4);
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = after(xml, "]]>", lt + 9);
      if (end >= 0 && this.depth > 0) this.handler.text(xml.slice(lt + 9, end - 3));
      return end;
    }
    // A chunk can end inside "<!--" or "<![CDATA["; wait until the kind is certain.
    if (xml.length - lt < 9) return -1;
    return after(xml, ">", lt + 2);
  }

  private localName(xml: string, start: number, end: number): string {
    let from = start;
    let i = start;
    for (; i < end; i++) {
      const c = xml.charCodeAt(i);
      if (c === 58 /* : */) from = i + 1;
      else if (c <= 32) break;
    }
    return xml.slice(from, i);
  }
}

function after(xml: string, terminator: string, from: number): number {
  const i = xml.indexOf(terminator, from);
  return i < 0 ? -1 : i + terminator.length;
}
