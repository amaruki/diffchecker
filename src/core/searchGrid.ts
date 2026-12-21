import { cellRaw, cellText, hasFormattedText, isDateSerial, type PackedGrid } from "./pack";
import type { CellFormat } from "./format";

export interface GridSearch {
  /** Not empty. Matches any part of a cell, in any letter case. */
  query: string;
  /** Columns to skip, sorted ascending. */
  hidden: readonly number[];
  /** Also match formulas, for the view that shows them. */
  formulas: boolean;
}

const REGEXP_SYNTAX = /[\\^$.*+?()[\]{}|/-]/g;
/** Characters a formatted number can contain besides those of its format code. */
const NUMBER_CHARS = "0123456789 .,-+/():%e#";
/** Letters of English month and day names and of AM/PM, which date codes expand to. */
const DATE_NAME_CHARS = "abcdefghijlmnoprstuvwy";

/** Plain decimal formats, the most common ones: "0", "0.00", "#,##0", "#,##0.00". */
const PLAIN_DECIMAL = /^(#,##)?0(?:\.(0+))?$/;
/** Any part of a plain decimal, such as "-1,2" or ".50". */
const PLAIN_DECIMAL_PART = /^-?[\d,]*(?:\.\d*)?$/;
/** Above this, scaling by the decimals loses integer precision. */
const MAX_SCALED = 1e14;
/** Distinct values whose result is kept per format. Dates repeat; most other numbers do not. */
const MAX_REMEMBERED = 65_536;

/** False when no value under this format can contain the query, which saves formatting millions of cells. */
function canShow(format: CellFormat, query: string): boolean {
  if (format.affectsText) return true;
  const chars = NUMBER_CHARS + format.code.toLowerCase() + (format.isDate ? DATE_NAME_CHARS : "");
  return [...query].every((c) => chars.includes(c));
}

function plainDecimal(scaled: number, negative: boolean, decimals: number, grouped: boolean): string {
  const digits = String(scaled).padStart(decimals + 1, "0");
  const point = digits.length - decimals;
  let text = decimals > 0 ? `.${digits.slice(point)}` : "";
  let end = point;
  for (; grouped && end > 3; end -= 3) text = `,${digits.slice(end - 3, end)}${text}`;
  return (negative ? "-" : "") + digits.slice(0, end) + text;
}

/**
 * Tests the display text of cells under one format. The formatter costs 5 to 20 µs per call, so
 * plain decimals first check both ways the value can round, and repeated values reuse their result.
 */
function displayMatcher(grid: PackedGrid, format: CellFormat, query: string): (i: number) => boolean {
  if (!canShow(format, query)) return () => false;
  const shows = (i: number) => cellText(grid, i).toLowerCase().includes(query);
  const plain = PLAIN_DECIMAL.exec(format.code);
  if (plain) {
    const grouped = plain[1] !== undefined;
    const decimals = plain[2]?.length ?? 0;
    const scale = 10 ** decimals;
    const possible = PLAIN_DECIMAL_PART.test(query);
    return (i) => {
      const value = Number(cellRaw(grid, i));
      const down = Math.floor(Math.abs(value) * scale);
      // Text cells give NaN here and take the formatter, like numbers too large to scale.
      if (!(down < MAX_SCALED)) return shows(i);
      if (!possible) return false;
      const mayShow = (scaled: number) => plainDecimal(scaled, value < 0, decimals, grouped).includes(query);
      return (mayShow(down) || mayShow(down + 1)) && shows(i);
    };
  }
  const remembered = new Map<string, boolean>();
  return (i) => {
    const key = grid.types[i]! + cellRaw(grid, i);
    const known = remembered.get(key);
    if (known !== undefined) return known;
    const result = shows(i);
    if (remembered.size < MAX_REMEMBERED) remembered.set(key, result);
    return result;
  };
}

/** Tests one cell at a time by the same rule as `searchGrid`. `query` is in lower case. */
export function cellMatcher(grid: PackedGrid, query: string): (i: number) => boolean {
  const shown = grid.formats.map((format) => displayMatcher(grid, format, query));
  return (i) =>
    (!isDateSerial(grid, i) && cellRaw(grid, i).toLowerCase().includes(query)) ||
    (hasFormattedText(grid, i) && shown[grid.formatIds[i]!]!(i));
}

/** Mark every cell whose slice of `text` contains the pattern. One scan of the joined text is far faster than one per cell. */
function markMatches(text: string, ends: Int32Array, pattern: RegExp, found: Uint8Array): void {
  pattern.lastIndex = 0;
  let cell = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    while (ends[cell]! <= m.index) cell++;
    if (m.index + m[0].length <= ends[cell]!) {
      found[cell] = 1;
      pattern.lastIndex = ends[cell]!;
    } else {
      // The match runs into the next cell's text; a real one can still start one character later.
      pattern.lastIndex = m.index + 1;
    }
  }
}

/** Indexes of the cells that match, ascending. A cell matches on its raw value or on the text the grid shows. */
export function searchGrid(grid: PackedGrid, { query, hidden, formulas }: GridSearch): Int32Array<ArrayBuffer> {
  const found = new Uint8Array(grid.cols.length);
  const pattern = new RegExp(query.replace(REGEXP_SYNTAX, "\\$&"), "gi");
  markMatches(grid.raw, grid.rawEnd, pattern, found);

  const lower = query.toLowerCase();
  const matchers = grid.formats.map((format) => displayMatcher(grid, format, lower));
  const skipped = new Set(hidden);
  let count = 0;
  const inFormula = new Uint8Array(formulas ? grid.cols.length : 0);
  if (formulas) markMatches(grid.formula, grid.formulaEnd, pattern, inFormula);
  for (let i = 0; i < found.length; i++) {
    if (skipped.has(grid.cols[i]!)) {
      found[i] = 0;
      continue;
    }
    // The raw value of a date is a day count that no user would search for.
    if (isDateSerial(grid, i)) found[i] = 0;
    if (found[i] === 0 && hasFormattedText(grid, i) && matchers[grid.formatIds[i]!]!(i)) found[i] = 1;
    if (formulas && inFormula[i] === 1) found[i] = 1;
    count += found[i]!;
  }

  const out = new Int32Array(count);
  for (let i = 0, k = 0; i < found.length; i++) if (found[i] === 1) out[k++] = i;
  return out;
}
