import type { CellDiff, CellStatus, ChangeKind } from "./types";

/**
 * CellDiffs are immutable and only (column, status, kind) distinguishes them, so equal ones are
 * shared: two unrelated workbooks produce one entry per cell, which is millions of objects.
 */
const cellDiffs = new Map<string, CellDiff[]>();

export function cellDiff(col: number, status: CellStatus, kind?: ChangeKind): CellDiff {
  const group = kind ?? status;
  let byCol = cellDiffs.get(group);
  if (!byCol) cellDiffs.set(group, (byCol = []));
  return (byCol[col] ??= kind === undefined ? { col, status } : { col, status, kind });
}

/** At least one of the two must differ. */
export function changeKind(formulaChanged: boolean, valueChanged: boolean): ChangeKind {
  if (formulaChanged && valueChanged) return "both";
  return formulaChanged ? "formula" : "value";
}
