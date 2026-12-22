import type { DiffOptions } from "./types";

/**
 * The form in which texts, numbers and formulas are compared. Two of them are equal when their
 * normalized forms are equal. Number formats and styles never take part.
 */

/** The options that decide which texts are equal. */
export type TextFolding = Pick<DiffOptions, "ignoreCase" | "trimWhitespace">;

export function normalizeText(s: string, opts: TextFolding): string {
  let out = s;
  if (opts.trimWhitespace) out = out.trim();
  if (opts.ignoreCase) out = out.toLowerCase();
  return out;
}

/**
 * Excel stores 15 significant digits; anything past that is float noise.
 * A decimal string of 15 or fewer characters has at most 15 significant digits,
 * so it skips the slower toPrecision round trip.
 */
export function canonicalNumber(n: number): string {
  const s = String(n);
  if (s.length <= 15 || !Number.isFinite(n)) return s;
  return String(Number(n.toPrecision(15)));
}

export function normalizeFormula(formula: string, opts: TextFolding): string {
  const f = opts.trimWhitespace ? formula.trim() : formula;
  return opts.ignoreCase ? f.toUpperCase() : f;
}
