import { addTextToHash, HASH_SEED, IdTable, isSameText } from "../core/idTable";
import type { PackedLines } from "./pack";

const COMMA = 44;

/**
 * Per line, a number that equal lines of either side share. In JSON a trailing comma is layout,
 * not content: appending an array element must not change the line above.
 */
export function lineIds(left: PackedLines, right: PackedLines, ignoreTrailingComma: boolean): { left: Int32Array; right: Int32Array } {
  const startOf = (lines: PackedLines, i: number): number => (i === 0 ? 0 : lines.ends[i - 1]!);
  const endOf = (lines: PackedLines, i: number): number => {
    const end = lines.ends[i]!;
    return ignoreTrailingComma && end > startOf(lines, i) && lines.text.charCodeAt(end - 1) === COMMA ? end - 1 : end;
  };
  // One numbering for the lines of both sides: the left ones first.
  const sideOf = (item: number): PackedLines => (item < left.count ? left : right);
  const lineOf = (item: number): number => (item < left.count ? item : item - left.count);
  const table = new IdTable(left.count + right.count, (x, y) => {
    const a = sideOf(x);
    const i = lineOf(x);
    const b = sideOf(y);
    const j = lineOf(y);
    return isSameText(a.text, startOf(a, i), endOf(a, i), b.text, startOf(b, j), endOf(b, j));
  });
  const idsOf = (lines: PackedLines, firstItem: number): Int32Array => {
    const ids = new Int32Array(lines.count);
    for (let i = 0; i < ids.length; i++) ids[i] = table.id(addTextToHash(HASH_SEED, lines.text, startOf(lines, i), endOf(lines, i)), firstItem + i);
    return ids;
  };
  return { left: idsOf(left, 0), right: idsOf(right, left.count) };
}
