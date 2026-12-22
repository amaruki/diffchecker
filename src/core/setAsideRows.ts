import { ascending } from "./ascending";
import type { SetAsideRows, WorkbookSide } from "./types";

const NONE: readonly number[] = [];

export function setAsideRowsOf(list: readonly SetAsideRows[], side: WorkbookSide, sheet: string | null): readonly number[] {
  return list.find((entry) => entry.side === side && entry.sheet === sheet)?.rows ?? NONE;
}

/** Replace the rows set aside from one sheet of one file. `rows` is sorted ascending. */
export function replaceSetAsideRows(
  list: readonly SetAsideRows[],
  side: WorkbookSide,
  sheet: string | null,
  rows: readonly number[],
): SetAsideRows[] {
  const others = list.filter((entry) => entry.side !== side || entry.sheet !== sheet);
  return sheet === null || rows.length === 0 ? others : [...others, { side, sheet, rows }];
}

/** Row numbers belong to one file, so they follow it when the two files trade places. */
export function swapSetAsideSides(list: readonly SetAsideRows[]): SetAsideRows[] {
  return list.map((entry) => ({ ...entry, side: entry.side === "original" ? "modified" : "original" }));
}

/** The rows that stay, ascending. The rows below a gap move up, so they can match again. */
export function remainingRows(rowCount: number, setAside: readonly number[]): Int32Array {
  const rows = ascending(rowCount);
  if (setAside.length === 0) return rows;
  const removed = new Set(setAside);
  return rows.filter((r) => !removed.has(r));
}
