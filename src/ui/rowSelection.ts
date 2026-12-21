import type { PackedRows } from "../core/pack";
import type { WorkbookSide } from "../core/types";
import { lowerBound } from "./navigation";

export interface RowSelection {
  /** Selected row indexes in each file's sheet. */
  rows: Record<WorkbookSide, ReadonlySet<number>>;
  /** Where the next range starts: the aligned row chosen last, and its side. */
  anchor: { side: WorkbookSide; k: number } | null;
}

export const NO_ROWS_SELECTED: RowSelection = { rows: { original: new Set(), modified: new Set() }, anchor: null };

export const sideRowsOf = (rows: PackedRows, side: WorkbookSide): Int32Array => (side === "original" ? rows.orig : rows.mod);

/** Choose one row, or with `extend` every visible row from the anchor to it. Choosing a selected row again removes it. */
export function selectRow(
  selection: RowSelection,
  rows: PackedRows,
  visible: Int32Array,
  side: WorkbookSide,
  k: number,
  extend: boolean,
): RowSelection {
  const sideRows = sideRowsOf(rows, side);
  const row = sideRows[k]!;
  if (row < 0) return selection;
  const next = new Set(selection.rows[side]);
  const { anchor } = selection;
  if (extend && anchor?.side === side) {
    const [from, to] = anchor.k < k ? [anchor.k, k] : [k, anchor.k];
    for (let v = lowerBound(visible, from); v < visible.length && visible[v]! <= to; v++) {
      const r = sideRows[visible[v]!]!;
      if (r >= 0) next.add(r);
    }
  } else if (!next.delete(row)) {
    next.add(row);
  }
  return { rows: { ...selection.rows, [side]: next }, anchor: { side, k } };
}
