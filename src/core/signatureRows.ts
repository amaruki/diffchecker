import { cellDiff, changeKind } from "./cellDiff";
import { Interner } from "./intern";
import { cellSignature, formulaSignature, isAbsent, rowSignature, valueSignature } from "./normalize";
import type { RowComparison } from "./rowComparison";
import { forEachPresent } from "./sparse";
import type { Cell, CellDiff, DiffOptions, Row, RowSource } from "./types";

/** Collect present cells of a sparse row in ascending column order in O(populated) time. */
function presentEntries(row: Row | undefined, opts: DiffOptions): Array<{ col: number; cell: Cell }> {
  const out: Array<{ col: number; cell: Cell }> = [];
  if (!row) return out;
  forEachPresent(row, (cell, col) => {
    if (!isAbsent(cell, opts)) out.push({ col, cell });
  });
  return out;
}

/** Cell-by-cell comparison of two paired rows via sparse merge-join (O(|a| + |b|)). */
function diffRowCells(a: Row | undefined, b: Row | undefined, opts: DiffOptions): CellDiff[] {
  const ea = presentEntries(a, opts);
  const eb = presentEntries(b, opts);
  const cells: CellDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < ea.length || j < eb.length) {
    const left = ea[i];
    const right = eb[j];
    if (left && right && left.col === right.col) {
      if (cellSignature(left.cell, opts) !== cellSignature(right.cell, opts)) {
        const formulaChanged = formulaSignature(left.cell, opts) !== formulaSignature(right.cell, opts);
        const valueChanged = valueSignature(left.cell, opts) !== valueSignature(right.cell, opts);
        cells.push(cellDiff(left.col, "changed", changeKind(formulaChanged, valueChanged)));
      }
      i++;
      j++;
    } else if (left && (!right || left.col < right.col)) {
      cells.push(cellDiff(left.col, "removed"));
      i++;
    } else if (right) {
      cells.push(cellDiff(right.col, "added"));
      j++;
    }
  }
  return cells;
}

const NO_ROWS: RowSource = { length: 0, at: () => undefined };

/** Compares any rows under any options, at the cost of a signature string per row. */
export function compareRowsBySignature(original: RowSource | null, modified: RowSource | null, opts: DiffOptions): RowComparison {
  const a = original ?? NO_ROWS;
  const b = modified ?? NO_ROWS;
  const signatures = new Interner();
  const noCells = signatures.id("");
  const idsOf = (rows: RowSource): Int32Array => {
    const ids = new Int32Array(rows.length);
    for (let r = 0; r < ids.length; r++) ids[r] = signatures.id(rowSignature(rows.at(r), opts));
    return ids;
  };
  const originalIds = idsOf(a);
  const modifiedIds = idsOf(b);
  return {
    originalIds,
    modifiedIds,
    hasCells: (side, row) => (side === "original" ? originalIds : modifiedIds)[row] !== noCells,
    addedCells: (row) => presentEntries(b.at(row), opts).map(({ col }) => cellDiff(col, "added")),
    removedCells: (row) => presentEntries(a.at(row), opts).map(({ col }) => cellDiff(col, "removed")),
    changedCells: (rowA, rowB) => diffRowCells(a.at(rowA), b.at(rowB), opts),
  };
}
