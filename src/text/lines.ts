import type { Interner } from "../core/intern";
import type { TextDiffOptions } from "./types";

type LineOptions = Pick<TextDiffOptions, "ignoreWhitespace" | "ignoreCase">;

/**
 * Split on \r\n, \r or \n. A final line terminator does not create an extra empty line,
 * so "a\nb\n" and "a\nb" both give ["a", "b"]. "" gives [].
 */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Offset of the first character of each line. Expects "\n" line endings; "a\n" has two lines, as in an editor. */
export function lineStarts(text: string): Int32Array {
  let count = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) count++;
  const starts = new Int32Array(count);
  let line = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts[++line] = i + 1;
  return starts;
}

/** Comparison form of a line under the text options. */
export function normalizeLine(line: string, opts: LineOptions): string {
  let out = line;
  if (opts.ignoreWhitespace) out = out.trim().replace(/\s+/g, " ");
  if (opts.ignoreCase) out = out.toLowerCase();
  return out;
}

export function isBlank(line: string): boolean {
  return /^\s*$/.test(line);
}

/** Normalize line endings only; used to explain why equal-looking texts are not byte-identical. */
export function unifyLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

const WORD_RE = /[\p{L}\p{N}_]+/gu;
const MAX_LINE_WORDS = 512;

/** Words of a line (letters, digits, underscore), in order. */
export function lineWords(line: string): string[] {
  return line.match(WORD_RE) ?? [];
}

/** The words of a line as interned ids, sorted ascending. A repeated word appears once per use. */
export type WordBag = Int32Array;

/** Bounded word multiset. Lines are comparable only when their bags use the same `words`. */
export function lineWordBag(line: string, words: Interner, maxWords = MAX_LINE_WORDS): WordBag {
  const ids: number[] = [];
  for (const m of line.matchAll(WORD_RE)) {
    ids.push(words.id(m[0]));
    if (ids.length >= maxWords) break;
  }
  return Int32Array.from(ids).sort();
}

/** Dice coefficient between two word multisets, from 0 to 1. Merges the sorted ids, because a gap compares every pair of its lines. */
export function wordBagSimilarity(a: WordBag, b: WordBag): number {
  if (a.length === 0 || b.length === 0) return 0;
  let common = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const d = a[i]! - b[j]!;
    if (d === 0) common++;
    if (d <= 0) i++;
    if (d >= 0) j++;
  }
  return (2 * common) / (a.length + b.length);
}

/**
 * Dice coefficient of two word multisets, from 0 to 1: 2·common / (|a| + |b|).
 * Lines without words (brackets, punctuation) score 0 against everything.
 */
export function wordSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of b) {
    const c = counts.get(w);
    if (c) {
      common++;
      counts.set(w, c - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}
