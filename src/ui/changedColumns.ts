import { ROW_STATUS, type PackedRows } from "../core/pack";

const CHANGED = ROW_STATUS.indexOf("changed");

/**
 * The columns that hold a difference inside a changed row, plus the one that identifies the row.
 * Added and removed rows differ in every column, so they do not count. Without a changed row,
 * all columns stay.
 */
export function onlyChangedColumns(columns: Int32Array, rows: PackedRows, idColumn: number): Int32Array {
  const changed = new Set<number>();
  for (let k = 0; k < rows.length; k++) {
    if (rows.status[k] !== CHANGED) continue;
    for (let p = rows.cellPtr[k]!; p < rows.cellPtr[k + 1]!; p++) changed.add(rows.cellCol[p]!);
  }
  return changed.size === 0 ? columns : columns.filter((c) => c === idColumn || changed.has(c));
}
