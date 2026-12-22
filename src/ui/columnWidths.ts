import { CellCode, cellFormula, cellIndex, cellText, ROW_STATUS, type PackedGrid, type PackedRows } from "../core/pack";

const MIN_W = 72;
/** Longer text is cut; the bar above the grid shows it in full. */
const MAX_W = 320;
/** Width of a digit in the grid font at 13px. Most letters are narrower. */
const CHAR_W = 7.8;
const PADDING = 18;
/** Space between the old and the new value of a changed cell. */
const VALUE_GAP = 6;
/** Column letters beside the name in the header row. */
const LETTERS_W = 22;

/** Limits that keep the measurement short on sheets with millions of cells. */
const SAMPLE_ROWS = 300;
const SAMPLE_CELLS = 20_000;
const SAMPLE_CHANGES = 2_000;

const CHANGED = ROW_STATUS.indexOf("changed");

function shownText(grid: PackedGrid, i: number, formulas: boolean): string {
  const formula = formulas ? cellFormula(grid, i) : null;
  return formula === null ? cellText(grid, i) : `=${formula}`;
}

/** Width in px of every column, from a sample of the rows of both sides and from the changed cells. */
export function columnWidths(
  columnCount: number,
  rows: PackedRows,
  left: PackedGrid | null,
  right: PackedGrid | null,
  formulas: boolean,
): Int32Array {
  const widths = new Int32Array(columnCount).fill(MIN_W);
  const fit = (column: number, chars: number, extra = 0) => {
    const width = Math.min(MAX_W, Math.ceil(chars * CHAR_W) + PADDING + extra);
    if (column < columnCount && width > widths[column]!) widths[column] = width;
  };

  for (const grid of [left, right]) {
    if (!grid) continue;
    const step = Math.max(1, Math.floor(grid.rowCount / SAMPLE_ROWS));
    let budget = SAMPLE_CELLS;
    for (let r = 0; r < grid.rowCount && budget > 0; r += step) {
      for (let i = grid.rowPtr[r]!; i < grid.rowPtr[r + 1]! && budget > 0; i++, budget--) {
        fit(grid.cols[i]!, shownText(grid, i, formulas).length, r === 0 ? LETTERS_W : 0);
      }
    }
  }

  if (left && right) {
    let budget = SAMPLE_CHANGES;
    for (let k = 0; k < rows.length && budget > 0; k++) {
      if (rows.status[k] !== CHANGED) continue;
      for (let p = rows.cellPtr[k]!; p < rows.cellPtr[k + 1]! && budget > 0; p++, budget--) {
        if (rows.cellCode[p]! < CellCode.ChangedValue) continue;
        const column = rows.cellCol[p]!;
        const a = cellIndex(left, rows.orig[k]!, column);
        const b = cellIndex(right, rows.mod[k]!, column);
        const chars = (a < 0 ? 0 : shownText(left, a, formulas).length) + (b < 0 ? 0 : shownText(right, b, formulas).length);
        fit(column, chars, VALUE_GAP);
      }
    }
  }
  return widths;
}

/** Left edge of each shown column, followed by the total width. */
export function columnOffsets(columns: Int32Array, widths: Int32Array): Int32Array {
  const offsets = new Int32Array(columns.length + 1);
  for (let i = 0; i < columns.length; i++) offsets[i + 1] = offsets[i]! + widths[columns[i]!]!;
  return offsets;
}
