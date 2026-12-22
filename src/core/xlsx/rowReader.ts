import { serialToMs, type CellFormat } from "../format";
import { addTextToHash, addToHash } from "../idTable";
import { canonicalNumber } from "../normalize";
import { TYPE_INDEX, type CellSink, type PackedGrid, type StoredType } from "../pack";
import { addMomentToHash, hashValue, seedOfType } from "../valueHash";
import { MAX_SHEET_COLS, MAX_SHEET_ROWS, MAX_WORKBOOK_CHARS } from "./limits";
import { movableFormula, type SharedFormula, type SharedFormulas } from "./sharedFormula";
import type { SharedText } from "./sharedText";

/**
 * Reads worksheet rows from UTF-8 bytes into a packed grid, with no string per cell. It knows only
 * the forms that spreadsheet programs write for ordinary cells. `readRow` rejects any other row
 * without effect, and the caller passes that row through the XML tokenizer and SheetHandler.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const ascii = (text: string): Uint8Array => encoder.encode(text);
const VALUE_END = ascii("</v></c>");
const INLINE_START = ascii("<is><t>");
const INLINE_END = ascii("</t></is></c>");
const FORMULA_START = ascii("<f");
const SHARED = ascii("t=\"shared\"");
const SHARED_ID = ascii("si=\"");
const SHARED_RANGE = ascii("ref=\"");
const FORMULA_END = ascii("</f>");
const VALUE_START = ascii("<v>");
const ROW_END = ascii("</row>");
const STR = ascii("str");
const INLINE_STR = ascii("inlineStr");
const TRUE = ascii("true");
const FALSE = ascii("false");

const SPACE = 32;
const QUOTE = 34;
const AMPERSAND = 38;
const MINUS = 45;
const DOT = 46;
const SLASH = 47;
const ZERO = 48;
const NINE = 57;
const LT = 60;
const EQUALS = 61;
const GT = 62;
const UNDERSCORE = 95;

/** Digits that a double always keeps, so the text of such a number comes back unchanged. */
const MAX_EXACT_CHARS = 15;
/** String(number) writes smaller fractions with an exponent. */
const MAX_LEADING_ZEROS = 5;

function matches(bytes: Uint8Array, at: number, token: Uint8Array): boolean {
  for (let i = 0; i < token.length; i++) if (bytes[at + i] !== token[i]) return false;
  return true;
}

/** The digits in bytes[start, end) as a number; -1 when there are none, more than 9, or other characters. */
function digitsAt(bytes: Uint8Array, start: number, end: number): number {
  if (end <= start || end - start > 9) return -1;
  let value = 0;
  for (let i = start; i < end; i++) {
    const c = bytes[i]!;
    if (c < ZERO || c > NINE) return -1;
    value = value * 10 + c - ZERO;
  }
  return value;
}

/** True when the ASCII bytes are what String(parseFloat(them)) returns, which skips both conversions for most numbers. */
function isCanonicalNumber(bytes: Uint8Array, start: number, end: number): boolean {
  const first = bytes[start] === MINUS ? start + 1 : start;
  if (end - first > MAX_EXACT_CHARS) return false;
  let dot = -1;
  let leadingZeros = 0;
  let sawNonZero = false;
  for (let i = first; i < end; i++) {
    const c = bytes[i]!;
    if (c === DOT && dot < 0) dot = i;
    else if (c < ZERO || c > NINE) return false;
    else if (c !== ZERO) sawNonZero = true;
    else if (dot >= 0 && !sawNonZero) leadingZeros++;
  }
  const integerEnd = dot < 0 ? end : dot;
  if (integerEnd === first || (bytes[first] === ZERO && integerEnd - first > 1)) return false;
  if (!sawNonZero) return end - start === 1;
  return dot < 0 || (bytes[end - 1] !== ZERO && end - 1 > dot && leadingZeros <= MAX_LEADING_ZEROS);
}

/** End of plain text at `start`: ASCII up to the next "<", without escapes or line breaks to convert. -1 for other text. */
function plainTextEnd(bytes: Uint8Array, start: number): number {
  let i = start;
  for (let c = bytes[i]!; c !== LT; c = bytes[++i]!) {
    if (!(c < 128) || c === AMPERSAND || c === UNDERSCORE || c === 13) return -1;
  }
  return i;
}

/** UTF-8 text of one field of every cell. */
class ByteColumn {
  bytes: Uint8Array<ArrayBuffer>;
  length = 0;

  constructor(capacity: number) {
    this.bytes = new Uint8Array(capacity);
  }

  /** Makes room for `count` bytes after `length`. */
  reserve(length: number, count: number): void {
    const needed = length + count;
    if (needed <= this.bytes.length) return;
    if (needed > MAX_WORKBOOK_CHARS * 3) throw new Error("The block holds too much text.");
    const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
    grown.set(this.bytes);
    this.bytes = grown;
  }

  toString(): string {
    return decoder.decode(this.bytes.subarray(0, this.length));
  }
}

/** The shortest cell with content is `<c><v>1</v></c>`; anything near this size leaves room to spare. */
const MIN_CELL_BYTES = 8;

/**
 * Working arrays for one block. The blocks of a thread reuse them, because threads that allocate
 * tens of megabytes per block mostly wait for each other to receive memory.
 */
class Scratch {
  readonly cols: Int32Array;
  readonly types: Uint8Array;
  readonly formatIds: Uint16Array;
  readonly rawEnd: Int32Array;
  readonly formulaEnd: Int32Array;
  readonly hashes: Int32Array;
  readonly raw: ByteColumn;
  readonly formula = new ByteColumn(1024);

  constructor(readonly blockBytes: number) {
    const cells = Math.ceil(blockBytes / MIN_CELL_BYTES);
    this.cols = new Int32Array(cells);
    this.types = new Uint8Array(cells);
    this.formatIds = new Uint16Array(cells);
    this.rawEnd = new Int32Array(cells);
    this.formulaEnd = new Int32Array(cells);
    this.hashes = new Int32Array(cells);
    this.raw = new ByteColumn(blockBytes);
  }
}

/** What stays the same for every block of a workbook. */
export class RowContext {
  /** Hash of each shared string, computed at its first use. */
  readonly stringHashes: Int32Array;
  readonly isHashed: Uint8Array;
  readonly typeSeeds: Int32Array;
  readonly trueHash: number;
  readonly falseHash: number;
  private scratch: Scratch | null = null;

  constructor(
    readonly text: SharedText,
    readonly formats: readonly CellFormat[],
    readonly date1904: boolean,
    readonly hashSeed: number,
  ) {
    this.stringHashes = new Int32Array(text.byteEnds.length);
    this.isHashed = new Uint8Array(text.byteEnds.length);
    this.typeSeeds = new Int32Array(Object.keys(TYPE_INDEX).length);
    for (const [type, index] of Object.entries(TYPE_INDEX)) this.typeSeeds[index] = seedOfType(hashSeed, type as StoredType);
    this.trueHash = addTextToHash(this.typeSeeds[TYPE_INDEX.b]!, "true", 0, 4);
    this.falseHash = addTextToHash(this.typeSeeds[TYPE_INDEX.b]!, "false", 0, 5);
  }

  /** Only one RowReader can use it at a time. */
  scratchFor(blockBytes: number): Scratch {
    if (!this.scratch || this.scratch.blockBytes < blockBytes) this.scratch = new Scratch(blockBytes);
    this.scratch.raw.length = 0;
    this.scratch.formula.length = 0;
    return this.scratch;
  }

  hashOfString(index: number): number {
    if (this.isHashed[index] === 0) {
      const { bytes, byteEnds } = this.text;
      const value = decoder.decode(bytes.subarray(index === 0 ? 0 : byteEnds[index - 1], byteEnds[index]));
      this.stringHashes[index] = addTextToHash(this.typeSeeds[TYPE_INDEX.s]!, value, 0, value.length);
      this.isHashed[index] = 1;
    }
    return this.stringHashes[index]!;
  }
}

export class RowReader implements CellSink {
  /** The last row read, with or without cells. */
  lastRow: number;
  private cellCount = 0;
  private colCount = 0;
  private rowCount = 0;
  private rowPtr = new Int32Array(1024);
  private readonly cols: Int32Array;
  private readonly types: Uint8Array;
  private readonly formatIds: Uint16Array;
  private readonly rawEnd: Int32Array;
  private readonly formulaEnd: Int32Array;
  private readonly hashes: Int32Array;
  private readonly raw: ByteColumn;
  private rawChars = 0;
  private readonly formula: ByteColumn;
  private formulaChars = 0;
  /** Shared formulas that the row in progress defines. They count only when the whole row is read. */
  private rowFormulas: Array<{ id: string; formula: SharedFormula }> = [];

  /** `firstRow` is the row of the worksheet that becomes row 0 of the grid. */
  constructor(
    private readonly bytes: Uint8Array,
    private readonly context: RowContext,
    private readonly firstRow: number,
    private readonly shared: SharedFormulas,
  ) {
    const scratch = context.scratchFor(bytes.length);
    this.lastRow = firstRow - 1;
    this.cols = scratch.cols;
    this.types = scratch.types;
    this.formatIds = scratch.formatIds;
    this.rawEnd = scratch.rawEnd;
    this.formulaEnd = scratch.formulaEnd;
    this.hashes = scratch.hashes;
    this.raw = scratch.raw;
    this.formula = scratch.formula;
  }

  /** Reads the row whose "<row" starts at `start`. Returns the index after it, or -1 with nothing read. */
  readRow(start: number): number {
    const { unresolved } = this.shared;
    const count = unresolved.length;
    if (this.rowFormulas.length > 0) this.rowFormulas = [];
    const end = this.readCells(start);
    if (end < 0) unresolved.length = count;
    else for (const { id, formula } of this.rowFormulas) this.shared.define(id, formula);
    return end;
  }

  private readCells(start: number): number {
    const { bytes, context, cols, types, formatIds, rawEnd, formulaEnd, hashes, raw, formula } = this;
    const { text, formats, typeSeeds } = context;
    let i = start + 4;
    let row = -1;
    while (bytes[i] === SPACE) {
      const nameStart = ++i;
      while (bytes[i] !== EQUALS && bytes[i]! > SPACE) i++;
      const nameLength = i - nameStart;
      if (bytes[i] !== EQUALS || bytes[i + 1] !== QUOTE) return -1;
      const valueStart = (i += 2);
      while (i < bytes.length && bytes[i] !== QUOTE) i++;
      if (nameLength === 1 && bytes[nameStart] === 114 /* r */) row = digitsAt(bytes, valueStart, i) - 1;
      i++;
    }
    if (row <= this.lastRow || row >= MAX_SHEET_ROWS) return -1;
    if (bytes[i] === SLASH && bytes[i + 1] === GT) {
      this.lastRow = row;
      return i + 2;
    }
    if (bytes[i++] !== GT) return -1;

    // Counters stay local until the row is complete, so a rejected row leaves no trace.
    let cell = this.cellCount;
    let rawLength = raw.length;
    let rawChars = this.rawChars;
    let formulaLength = formula.length;
    let formulaChars = this.formulaChars;
    let previousCol = -1;
    while (!matches(bytes, i, ROW_END)) {
      if (bytes[i] !== LT || bytes[i + 1] !== 99 /* c */) return -1;
      i += 2;
      let col = previousCol + 1;
      let formatId = 0;
      let kind = 110; /* n */
      while (bytes[i] === SPACE) {
        const name = bytes[i + 1]!;
        if (bytes[i + 2] !== EQUALS || bytes[i + 3] !== QUOTE) return -1;
        const from = (i += 4);
        if (name === 114 /* r */) {
          let named = 0;
          for (let c = bytes[i]!; c >= 65 && c <= 90 && i - from < 4; c = bytes[++i]!) named = named * 26 + c - 64;
          if (named > 0) col = named - 1;
          while (bytes[i]! >= ZERO && bytes[i]! <= NINE) i++;
          if (bytes[i] !== QUOTE) return -1;
        } else if (name === 115 /* s */) {
          while (bytes[i]! >= ZERO && bytes[i]! <= NINE) i++;
          formatId = digitsAt(bytes, from, i);
          if (formatId < 0 || bytes[i] !== QUOTE) return -1;
        } else if (name === 116 /* t */) {
          if (bytes[i + 1] === QUOTE) kind = bytes[i++]!;
          else if (matches(bytes, i, STR) && bytes[i + 3] === QUOTE) (kind = -1), (i += 3);
          else if (matches(bytes, i, INLINE_STR) && bytes[i + 9] === QUOTE) (kind = -2), (i += 9);
          else return -1;
        } else return -1;
        i++;
      }
      if (col <= previousCol || col >= MAX_SHEET_COLS) return -1;
      previousCol = col;
      if (bytes[i] === SLASH && bytes[i + 1] === GT) {
        // A cell with only a style.
        i += 2;
        continue;
      }
      if (bytes[i++] !== GT) return -1;

      if (matches(bytes, i, FORMULA_START)) {
        i += 2;
        let isShared = false;
        let id = "";
        while (bytes[i] === SPACE) {
          i++;
          if (matches(bytes, i, SHARED)) {
            isShared = true;
            i += SHARED.length;
            continue;
          }
          const isId = matches(bytes, i, SHARED_ID);
          if (!isId && !matches(bytes, i, SHARED_RANGE)) return -1;
          const from = (i += isId ? SHARED_ID.length : SHARED_RANGE.length);
          while (bytes[i]! >= ZERO && bytes[i] !== AMPERSAND && bytes[i] !== LT) i++;
          if (bytes[i] !== QUOTE) return -1;
          if (isId) id = asciiText(bytes, from, i);
          i++;
        }
        if (isShared !== (id !== "")) return -1;
        const isClosed = bytes[i] === SLASH && bytes[i + 1] === GT;
        if (!isClosed && bytes[i] !== GT) return -1;
        i += isClosed ? 2 : 1;
        const to = isClosed ? i : plainTextEnd(bytes, i);
        if (to < 0 || !(isClosed || matches(bytes, to, FORMULA_END))) return -1;
        if (to > i) {
          formula.reserve(formulaLength, to - i);
          for (let k = i; k < to; k++) formula.bytes[formulaLength++] = bytes[k]!;
          formulaChars += to - i;
          if (isShared) this.rowFormulas.push({ id, formula: { formula: asciiText(bytes, i, to), row, col } });
        } else if (isShared) {
          const text = this.sharedFormulaAt(id, row, col);
          formula.reserve(formulaLength, text.length);
          for (let k = 0; k < text.length; k++) {
            const c = text.charCodeAt(k);
            if (c > 127) return -1;
            formula.bytes[formulaLength++] = c;
          }
          formulaChars += text.length;
        }
        i = isClosed ? to : to + FORMULA_END.length;
      }

      let type: number;
      let hash: number;
      if (kind < 0) {
        const isInline = kind === -2;
        const opening = isInline ? INLINE_START : VALUE_START;
        const closing = isInline ? INLINE_END : VALUE_END;
        if (!matches(bytes, i, opening)) return -1;
        const from = i + opening.length;
        const to = plainTextEnd(bytes, from);
        if (to < 0 || !matches(bytes, to, closing)) return -1;
        type = TYPE_INDEX.s;
        hash = typeSeeds[type]!;
        raw.reserve(rawLength, to - from);
        for (let k = from; k < to; k++) {
          const c = bytes[k]!;
          raw.bytes[rawLength++] = c;
          hash = addToHash(hash, c);
        }
        rawChars += to - from;
        i = to + closing.length;
      } else {
        if (!matches(bytes, i, VALUE_START)) return -1;
        const from = i + 3;
        const to = plainTextEnd(bytes, from);
        if (to <= from || !matches(bytes, to, VALUE_END)) return -1;
        i = to + VALUE_END.length;
        if (kind === 115 /* s */) {
          const index = digitsAt(bytes, from, to);
          if (index < 0 || index >= text.byteEnds.length) return -1;
          type = TYPE_INDEX.s;
          hash = context.hashOfString(index);
          const textStart = index === 0 ? 0 : text.byteEnds[index - 1]!;
          const textEnd = text.byteEnds[index]!;
          raw.reserve(rawLength, textEnd - textStart);
          const { bytes: target } = raw;
          for (let k = textStart; k < textEnd; k++) target[rawLength++] = text.bytes[k]!;
          rawChars += text.charEnds[index]! - (index === 0 ? 0 : text.charEnds[index - 1]!);
        } else if (kind === 110 /* n */) {
          const isDateFormat = formats[formatId]?.isDate === true;
          if (!isDateFormat && isCanonicalNumber(bytes, from, to)) {
            type = TYPE_INDEX.n;
            hash = typeSeeds[type]!;
            raw.reserve(rawLength, to - from);
            const { bytes: target } = raw;
            for (let k = from; k < to; k++) {
              const c = bytes[k]!;
              target[rawLength++] = c;
              hash = addToHash(hash, c);
            }
            rawChars += to - from;
          } else {
            const value = numberAt(bytes, from, to);
            const ms = isDateFormat ? serialToMs(value, context.date1904) : NaN;
            const stored = String(value);
            if (Number.isNaN(ms)) {
              type = TYPE_INDEX.n;
              const canonical = canonicalNumber(value);
              hash = addTextToHash(typeSeeds[type]!, canonical, 0, canonical.length);
            } else {
              type = TYPE_INDEX.dateSerial;
              hash = addMomentToHash(typeSeeds[type]!, ms);
            }
            raw.reserve(rawLength, stored.length);
            for (let k = 0; k < stored.length; k++) raw.bytes[rawLength++] = stored.charCodeAt(k);
            rawChars += stored.length;
          }
        } else if (kind === 98 /* b */ && to - from === 1) {
          const isTrue = bytes[from] === 49;
          const word = isTrue ? TRUE : FALSE;
          type = TYPE_INDEX.b;
          hash = isTrue ? context.trueHash : context.falseHash;
          raw.reserve(rawLength, word.length);
          raw.bytes.set(word, rawLength);
          rawLength += word.length;
          rawChars += word.length;
        } else return -1;
      }
      cols[cell] = col;
      types[cell] = type;
      formatIds[cell] = formatId;
      rawEnd[cell] = rawChars;
      formulaEnd[cell] = formulaChars;
      hashes[cell] = hash;
      cell++;
      if (col >= this.colCount) this.colCount = col + 1;
    }

    this.lastRow = row;
    if (cell > this.cellCount) this.openRow(row);
    this.cellCount = cell;
    raw.length = rawLength;
    this.rawChars = rawChars;
    formula.length = formulaLength;
    this.formulaChars = formulaChars;
    return i + ROW_END.length;
  }

  add(row: number, col: number, type: StoredType, raw: string, formatId: number, formula: string): void {
    this.openRow(row);
    const cell = this.cellCount++;
    const typeIndex = TYPE_INDEX[type];
    this.rawChars += this.append(this.raw, raw);
    this.formulaChars += this.append(this.formula, formula);
    this.cols[cell] = col;
    this.types[cell] = typeIndex;
    this.formatIds[cell] = formatId;
    this.rawEnd[cell] = this.rawChars;
    this.formulaEnd[cell] = this.formulaChars;
    this.hashes[cell] = hashValue(type, raw, this.context.date1904, this.context.hashSeed);
    if (col >= this.colCount) this.colCount = col + 1;
  }

  finish(): PackedGrid {
    const { cellCount, rowCount, context } = this;
    const rowPtr = this.rowPtr.slice(0, rowCount + 1);
    rowPtr[rowCount] = cellCount;
    return {
      rowCount,
      colCount: this.colCount,
      rowPtr,
      cols: this.cols.slice(0, cellCount),
      types: this.types.slice(0, cellCount),
      formatIds: this.formatIds.slice(0, cellCount),
      formats: context.formats,
      date1904: context.date1904,
      rawEnd: this.rawEnd.slice(0, cellCount),
      raw: this.raw.toString(),
      formulaEnd: this.formulaEnd.slice(0, cellCount),
      formula: this.formula.toString(),
      valueHashes: { seed: context.hashSeed, hashes: this.hashes.slice(0, cellCount) },
    };
  }

  /** "" for a formula that an earlier block must define. */
  private sharedFormulaAt(id: string, row: number, col: number): string {
    const own = this.rowFormulas.findLast((entry) => entry.id === id);
    const text = own ? movableFormula(own.formula)(row, col) : this.shared.at(id, row, col);
    if (text === undefined) this.shared.unresolved.push({ id, row, col });
    return text ?? "";
  }

  /** Characters added. */
  private append(column: ByteColumn, text: string): number {
    if (text === "") return 0;
    column.reserve(column.length, text.length * 3);
    const start = column.length;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c > 127) {
        const target = column.bytes.subarray(start);
        const { written } = encoder.encodeInto(text, target);
        if (decoder.decode(target.subarray(0, written)) !== text) throw new Error("UTF-8 cannot hold half of a surrogate pair.");
        column.length = start + written;
        return text.length;
      }
      column.bytes[start + i] = c;
    }
    column.length = start + text.length;
    return text.length;
  }

  /** The cells from `cellCount` on belong to `row`. */
  private openRow(row: number): void {
    const target = row - this.firstRow;
    if (target + 2 > this.rowPtr.length) {
      const grown = new Int32Array(Math.max(target + 2, this.rowPtr.length * 2));
      grown.set(this.rowPtr);
      this.rowPtr = grown;
    }
    while (this.rowCount <= target) this.rowPtr[this.rowCount++] = this.cellCount;
  }
}

function numberAt(bytes: Uint8Array, start: number, end: number): number {
  return parseFloat(asciiText(bytes, start, end));
}

function asciiText(bytes: Uint8Array, start: number, end: number): string {
  let text = "";
  for (let i = start; i < end; i++) text += String.fromCharCode(bytes[i]!);
  return text;
}
