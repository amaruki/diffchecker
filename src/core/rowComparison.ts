import type { CellDiff, WorkbookSide } from "./types";

/** How the rows of one sheet pair compare under the active options. Rows are 0-based indexes of their side. */
export interface RowComparison {
  /** Per row, a number that equal rows of either side share. */
  originalIds: Int32Array;
  modifiedIds: Int32Array;
  /** False when no cell of the row takes part in the comparison. */
  hasCells(side: WorkbookSide, row: number): boolean;
  /** Every compared cell of a row that exists on one side only. */
  addedCells(modifiedRow: number): CellDiff[];
  removedCells(originalRow: number): CellDiff[];
  /** The cells that differ between two paired rows, by ascending column. */
  changedCells(originalRow: number, modifiedRow: number): CellDiff[];
}
