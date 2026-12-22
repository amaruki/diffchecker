/**
 * JSON numbers that a double cannot hold, such as 64-bit ids. JSON.parse would round them, so two
 * different ids could compare as equal. They pass through it as strings with a mark in front, and
 * equal numbers get equal strings, so only code that prints a value or names its type needs to know.
 */

/** Random, so that no string of a document can look like a number. */
const MARK = `\u0000${Math.random().toString(36).slice(2)}:`;

/** A double holds every shorter number that has no exponent. */
const MIN_INEXACT_LENGTH = 16;
const NUMBER = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

const QUOTE = 34;
const BACKSLASH = 92;
const PLUS = 43;
const MINUS = 45;
const DOT = 46;
const UPPER_E = 69;
const LOWER_E = 101;

export const isExactNumber = (value: string): boolean => value.charCodeAt(0) === 0 && value.startsWith(MARK);

/** The number as JSON text. */
export const exactNumberText = (value: string): string => value.slice(MARK.length);

/** The JSON text with a marked string in place of each number that a double cannot hold. */
export function markInexactNumbers(json: string): string {
  const parts: string[] = [];
  let copied = 0;
  let i = 0;
  while (i < json.length) {
    const c = json.charCodeAt(i);
    if (c === QUOTE) {
      i = stringEnd(json, i);
    } else if (c === MINUS || isDigit(c)) {
      const start = i++;
      let hasExponent = false;
      for (; i < json.length; i++) {
        const part = json.charCodeAt(i);
        if (isDigit(part) || part === DOT || part === PLUS || part === MINUS) continue;
        if (part !== LOWER_E && part !== UPPER_E) break;
        hasExponent = true;
      }
      if (!hasExponent && i - start < MIN_INEXACT_LENGTH) continue;
      const exact = inexactText(json.slice(start, i));
      if (exact === null) continue;
      parts.push(json.slice(copied, start), JSON.stringify(MARK + exact));
      copied = i;
    } else {
      i++;
    }
  }
  return parts.length === 0 ? json : parts.join("") + json.slice(copied);
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** Index after the closing quote, or the end of an incomplete text. */
function stringEnd(json: string, start: number): number {
  let end = json.indexOf('"', start + 1);
  while (end !== -1) {
    let slashes = 0;
    while (json.charCodeAt(end - 1 - slashes) === BACKSLASH) slashes++;
    if (slashes % 2 === 0) return end + 1;
    end = json.indexOf('"', end + 1);
  }
  return json.length;
}

/** One text per numeric value, in the form that JavaScript prints numbers. Null when a double holds it, or for invalid JSON. */
function inexactText(literal: string): string | null {
  const rounded = String(Number(literal));
  if (rounded === literal) return null;
  const match = NUMBER.exec(literal);
  if (!match) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const all = whole! + fraction;
  let from = 0;
  while (from < all.length && all.charCodeAt(from) === 48) from++;
  if (from === all.length) return null;
  let to = all.length;
  while (all.charCodeAt(to - 1) === 48) to--;
  const text = sign! + decimalText(all.slice(from, to), whole!.length - from + Number(exponent));
  return text === rounded ? null : text;
}

/** `point` is the number of digits before the decimal point. It can be negative or past the last digit. */
function decimalText(digits: string, point: number): string {
  if (point > 0 && point <= Math.max(21, digits.length)) {
    return point >= digits.length ? digits.padEnd(point, "0") : `${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  if (point > -6 && point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  const exponent = point - 1;
  return `${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}e${exponent < 0 ? "-" : "+"}${Math.abs(exponent)}`;
}
