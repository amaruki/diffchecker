import { alignBySequence, realignGaps, type RowIds, type RowPair } from "../core/align";
import { ascending } from "../core/ascending";
import { Interner } from "../core/intern";
import { inlineDiff } from "./inline";
import {
  arrayPairing,
  diffJson,
  exceedsJsonDepth,
  exceedsRawJsonDepth,
  JsonParseError,
  looksLikeJson,
  MAX_JSON_DEPTH,
  parseJson,
  printJson,
  type JsonValue,
} from "./json";
import { alignJsonLines } from "./jsonLines";
import { lineIds } from "./lineIds";
import { isBlank, lineWordBag, normalizeLine, splitLines, unifyLineEndings, wordBagSimilarity, type WordBag } from "./lines";
import { lineAt, packLines, type PackedLines } from "./pack";
import type { AlignedLine, TextCounts, TextDiff, TextDiffOptions, TextFormat, TextInput, TextNote } from "./types";

interface Prepared {
  format: TextFormat;
  left: PackedLines;
  right: PackedLines;
  /** Comparison form of each line; the same object as the displayed lines when the options change nothing. */
  formsL: PackedLines;
  formsR: PackedLines;
  notes: TextNote[];
  /** `pairs` holds every line of both sides. */
  json: { changes: NonNullable<TextDiff["json"]>; pairs: RowPair[] } | null;
}

const side = (i: number) => (i === 0 ? "Original" : "Modified");

function prepareText(a: TextInput, b: TextInput, opts: TextDiffOptions, notes: TextNote[]): Prepared {
  const leftLines = splitLines(a.text);
  const rightLines = splitLines(b.text);
  const left = packLines(leftLines);
  const right = packLines(rightLines);
  const forms = (lines: string[], packed: PackedLines) =>
    opts.ignoreWhitespace || opts.ignoreCase ? packLines(lines.map((l) => normalizeLine(l, opts))) : packed;
  return {
    format: "text",
    left,
    right,
    formsL: forms(leftLines, left),
    formsR: forms(rightLines, right),
    notes,
    json: null,
  };
}

/** Parse both sides as JSON, or explain why not and fall back to text. */
function prepare(a: TextInput, b: TextInput, opts: TextDiffOptions): Prepared {
  const inputs = [a, b];
  const nonEmpty = inputs.filter((x) => x.text.trim() !== "");
  const wantJson =
    opts.format === "json" ||
    (opts.format === "auto" && nonEmpty.length > 0 && nonEmpty.every((x) => looksLikeJson(x.name, x.text)));
  if (!wantJson) return prepareText(a, b, opts, []);

  const values: Array<JsonValue | undefined> = [];
  const notes: TextNote[] = [];
  inputs.forEach((input, i) => {
    if (input.text.trim() === "") {
      values.push(undefined);
      return;
    }
    if (exceedsRawJsonDepth(input.text, MAX_JSON_DEPTH)) {
      notes.push({
        level: "warning",
        message: `${side(i)} nests deeper than ${MAX_JSON_DEPTH} levels. Both sides are compared as plain text to stay safe.`,
      });
      return;
    }
    try {
      values.push(parseJson(input.text));
    } catch (err) {
      const detail = err instanceof JsonParseError ? err.message : String(err);
      notes.push({ level: "warning", message: `${side(i)} is not valid JSON (${detail}). Both sides are compared as plain text.` });
    }
  });
  if (notes.length > 0) return prepareText(a, b, opts, notes);

  for (let i = 0; i < values.length; i++) {
    if (exceedsJsonDepth(values[i], MAX_JSON_DEPTH)) {
      notes.push({
        level: "warning",
        message: `${side(i)} nests deeper than ${MAX_JSON_DEPTH} levels. Both sides are compared as plain text to stay safe.`,
      });
    }
  }
  if (notes.length > 0) return prepareText(a, b, opts, notes);

  try {
    const structure = { sortKeys: opts.sortKeys, pairArrays: arrayPairing(opts.sortKeys) };
    const pa = packLines(printJson(values[0], opts.sortKeys));
    const pb = packLines(printJson(values[1], opts.sortKeys));
    return {
      format: "json",
      left: pa,
      right: pb,
      formsL: pa,
      formsR: pb,
      notes,
      json: {
        changes: diffJson(values[0], values[1], structure),
        pairs: alignJsonLines(values[0], values[1], structure),
      },
    };
  } catch (err) {
    // Nesting deep enough or formatted size large enough to exceed safe limits.
    const detail = err instanceof Error ? err.message : String(err);
    return prepareText(a, b, opts, [{ level: "warning", message: `The JSON could not be formatted (${detail}). Compared as plain text.` }]);
  }
}

/** The lines that take part in the alignment, and the blank ones that do not. */
function linesToAlign(forms: PackedLines, ids: Int32Array, skipBlank: boolean): { lines: RowIds; blanks: number[] } {
  const all = ascending(ids.length);
  if (!skipBlank) return { lines: { index: all, id: ids }, blanks: [] };
  const blanks: number[] = [];
  const index = all.filter((line) => {
    const blank = isBlank(lineAt(forms, line));
    if (blank) blanks.push(line);
    return !blank;
  });
  return { lines: { index, id: index.map((line) => ids[line]!) }, blanks };
}

/** Lines in a gap pair as "changed" only when at least half their words match (Dice). */
const LINE_GAP = { minSimilarity: 0.5, cellLimit: 10_000 } as const;

/**
 * Line alignment: hash anchors first, then the lines between anchors pair by shared words,
 * so an edited line next to inserted lines pairs with its counterpart, not the line at the same offset.
 */
function alignLines(prep: Prepared, a: RowIds, b: RowIds, exact: (p: RowPair) => boolean): RowPair[] {
  const words = new Interner();
  const bagsL = new Map<number, WordBag>();
  const bagsR = new Map<number, WordBag>();
  const bag = (cache: Map<number, WordBag>, forms: PackedLines, i: number) => {
    let b = cache.get(i);
    if (!b) cache.set(i, (b = lineWordBag(lineAt(forms, i), words)));
    return b;
  };
  return realignGaps(alignBySequence(a, b), exact, {
    ...LINE_GAP,
    similarity: (i, j) => wordBagSimilarity(bag(bagsL, prep.formsL, i), bag(bagsR, prep.formsR, j)),
  });
}

/** `blank` marks a line that the options leave out of the comparison. */
type LinePair = RowPair & { blank?: true };

/**
 * Put skipped blank lines back in order. Blank lines that sit between the same two
 * aligned rows on both sides pair with each other; extras appear one-sided. All are "same".
 */
function withBlanks(pairs: RowPair[], blanksA: number[], blanksB: number[]): LinePair[] {
  const out: LinePair[] = [];
  let ia = 0;
  let ib = 0;
  const flush = (limitA: number, limitB: number) => {
    const fa: number[] = [];
    const fb: number[] = [];
    while (ia < blanksA.length && blanksA[ia]! < limitA) fa.push(blanksA[ia++]!);
    while (ib < blanksB.length && blanksB[ib]! < limitB) fb.push(blanksB[ib++]!);
    for (let k = 0; k < Math.max(fa.length, fb.length); k++) out.push({ orig: fa[k] ?? -1, mod: fb[k] ?? -1, blank: true });
  };
  if (blanksA.length + blanksB.length === 0) return pairs;
  for (const p of pairs) {
    flush(p.orig === -1 ? -1 : p.orig, p.mod === -1 ? -1 : p.mod);
    out.push(p);
  }
  flush(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  return out;
}

function pairTextLines(prep: Prepared, ids: { left: Int32Array; right: Int32Array }, skipBlank: boolean): LinePair[] {
  const exact = (p: RowPair) => p.orig !== -1 && p.mod !== -1 && ids.left[p.orig] === ids.right[p.mod];
  const a = linesToAlign(prep.formsL, ids.left, skipBlank);
  const b = linesToAlign(prep.formsR, ids.right, skipBlank);
  return withBlanks(alignLines(prep, a.lines, b.lines, exact), a.blanks, b.blanks);
}

export function diffTexts(original: TextInput, modified: TextInput, opts: TextDiffOptions): TextDiff {
  const prep = prepare(original, modified, opts);
  const ids = lineIds(prep.formsL, prep.formsR, prep.format === "json");
  const pairs = prep.json?.pairs ?? pairTextLines(prep, ids, opts.ignoreBlankLines);

  const trimInlineEdges = prep.format === "text" && opts.ignoreWhitespace;
  const tokenNorm =
    prep.format === "json"
      ? (t: string) => t
      : (t: string) => (opts.ignoreWhitespace && /^\s+$/.test(t) ? " " : opts.ignoreCase ? t.toLowerCase() : t);

  const counts: TextCounts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  const rows = pairs.map(({ orig, mod, blank }: LinePair): AlignedLine => {
    if (blank) {
      counts.unchanged++;
      return { orig, mod, status: "same" };
    }
    if (orig === -1) {
      counts.added++;
      return { orig, mod, status: "added" };
    }
    if (mod === -1) {
      counts.removed++;
      return { orig, mod, status: "removed" };
    }
    if (ids.left[orig] === ids.right[mod]) {
      counts.unchanged++;
      return { orig, mod, status: "same" };
    }
    counts.changed++;
    const hl = inlineDiff(lineAt(prep.left, orig), lineAt(prep.right, mod), tokenNorm, trimInlineEdges);
    return { orig, mod, status: "changed", hlOrig: hl.a, hlMod: hl.b };
  });

  const identical = counts.added + counts.removed + counts.changed === 0;
  const rawIdentical = original.text === modified.text;
  const notes = [...prep.notes];
  if (identical && !rawIdentical) {
    const normA = unifyLineEndings(original.text);
    const normB = unifyLineEndings(modified.text);
    const why =
      normA === normB
        ? "line endings"
        : normA.replace(/\n$/, "") === normB.replace(/\n$/, "")
          ? "line endings or a trailing newline"
          : prep.format === "json"
            ? "formatting or key order"
            : "whitespace, case or blank lines ignored by the options";
    notes.push({ level: "info", message: `The inputs are not byte-identical. They differ only in ${why}.` });
  }
  if (prep.format === "json" && !identical && prep.json?.changes.total === 0) {
    notes.push({ level: "info", message: "The documents hold the same data. Only the key order differs." });
  }

  return {
    format: prep.format,
    notes,
    left: prep.left,
    right: prep.right,
    rows,
    counts,
    identical,
    rawIdentical,
    json: prep.json?.changes ?? null,
  };
}
