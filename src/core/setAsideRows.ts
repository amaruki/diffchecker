import { utils } from "xlsx";
import { ascending } from "./ascending";
import type { SetAsideRows, SheetData, WorkbookSide } from "./types";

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

export interface ReducedSheet {
  sheet: SheetData;
  /** Row index in the full sheet of each row in the reduced one. */
  fullIndex: Int32Array;
}

/**
 * The sheet with the rows taken out and the rows below moved up, so they can match again.
 * A merge goes with them only when it covers rows that are set aside alone.
 */
export function withoutRows(sheet: SheetData, setAside: readonly number[]): ReducedSheet {
  if (setAside.length === 0) return { sheet, fullIndex: ascending(sheet.rows.length) };
  const removed = new Set(setAside);
  const { rows } = sheet;
  const kept = ascending(rows.length).filter((r) => !removed.has(r));
  return {
    sheet: {
      ...sheet,
      rows: { length: kept.length, at: (index) => (index < kept.length ? rows.at(kept[index]!) : undefined) },
      merges: sheet.merges.filter((range) => {
        const { s, e } = utils.decode_range(range);
        for (let r = s.r; r <= e.r; r++) if (!removed.has(r)) return true;
        return false;
      }),
    },
    fullIndex: kept,
  };
}
