import { alignByIndex, alignByKey, alignBySequence, type RowIds, type RowPair } from "./align";
import { ascending } from "./ascending";
import { comparedMerges } from "./merges";
import type { PackedSheet } from "./pack";
import { comparePackedRows, type RowComparison } from "./packedRows";
import { remainingRows } from "./setAsideRows";
import type { Steps } from "./steps";
import type { AlignedRow, DiffCounts, DiffOptions, WorkbookSide } from "./types";

export interface SheetContentDiff {
  colCount: number;
  rows: AlignedRow[];
  counts: DiffCounts;
  mergesAdded: string[];
  mergesRemoved: string[];
}

export function emptyCounts(): DiffCounts {
  return {
    addedRows: 0,
    removedRows: 0,
    changedRows: 0,
    addedCells: 0,
    removedCells: 0,
    changedCells: 0,
    mergeChanges: 0,
  };
}

export function hasDifferences(c: DiffCounts): boolean {
  return c.addedRows + c.removedRows + c.changedRows + c.mergeChanges > 0;
}

/** Parts of a sheet pair that take no part in the comparison. Indexes are sorted ascending. */
export interface LeftOut {
  /** The key column still matches rows when it is listed here. */
  columns: readonly number[];
  originalRows: readonly number[];
  modifiedRows: readonly number[];
}

const NOTHING_LEFT_OUT: LeftOut = { columns: [], originalRows: [], modifiedRows: [] };

/** Rows handled before a pause is possible. */
const ROWS_PER_STEP = 4096;

/** The rows that take part in matching. */
function matchedRows(comparison: RowComparison, side: WorkbookSide, opts: DiffOptions): RowIds {
  const ids = side === "original" ? comparison.originalIds : comparison.modifiedIds;
  const index = ascending(ids.length);
  if (!opts.ignoreEmpty) return { index, id: ids };
  const filled = index.filter((row) => comparison.hasCells(side, row));
  return { index: filled, id: filled.map((row) => ids[row]!) };
}

/** Numbers the key of each row; the rows of both sides share `keys`. */
function* keyIds(comparison: RowComparison, side: WorkbookSide, index: Int32Array, keys: Map<string, number>): Steps<RowIds> {
  const id = new Int32Array(index.length);
  for (let i = 0; i < id.length; i++) {
    if (i % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield;
    const key = comparison.keyOf(side, index[i]!);
    let known = keys.get(key);
    if (known === undefined) keys.set(key, (known = keys.size));
    id[i] = known;
  }
  return { index, id };
}

/**
 * Diff the contents of two sheets. Pass null for a side that does not exist
 * (added or removed sheet); every row of the other side is then added/removed.
 */
export function* diffSheetContents(
  original: PackedSheet | null,
  modified: PackedSheet | null,
  opts: DiffOptions,
  leftOut: LeftOut = NOTHING_LEFT_OUT,
): Steps<SheetContentDiff> {
  const origRows = original && { grid: original.grid, rows: remainingRows(original.grid.rowCount, leftOut.originalRows) };
  const modRows = modified && { grid: modified.grid, rows: remainingRows(modified.grid.rowCount, leftOut.modifiedRows) };
  const comparison = yield* comparePackedRows(origRows, modRows, opts, leftOut.columns);
  const { originalIds, modifiedIds } = comparison;
  const a = matchedRows(comparison, "original", opts);
  const b = matchedRows(comparison, "modified", opts);
  yield;
  let pairs: RowPair[];
  switch (opts.rowMatching) {
    case "index":
      pairs = alignByIndex(a.index, b.index);
      break;
    case "key": {
      const keys = new Map<string, number>();
      pairs = alignByKey(yield* keyIds(comparison, "original", a.index, keys), yield* keyIds(comparison, "modified", b.index, keys));
      break;
    }
    case "aligned":
      pairs = alignBySequence(a, b);
  }
  yield;
  const counts = emptyCounts();
  const rows: AlignedRow[] = new Array(pairs.length);

  for (let k = 0; k < pairs.length; k++) {
    if (k % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield;
    const { orig: o, mod: m } = pairs[k]!;
    const origIndex = origRows && o !== -1 ? origRows.rows[o]! : -1;
    const modIndex = modRows && m !== -1 ? modRows.rows[m]! : -1;
    if (o === -1) {
      const cells = comparison.addedCells(m);
      counts.addedRows++;
      counts.addedCells += cells.length;
      rows[k] = { orig: -1, mod: modIndex, status: "added", cells };
    } else if (m === -1) {
      const cells = comparison.removedCells(o);
      counts.removedRows++;
      counts.removedCells += cells.length;
      rows[k] = { orig: origIndex, mod: -1, status: "removed", cells };
    } else if (originalIds[o] === modifiedIds[m]) {
      rows[k] = { orig: origIndex, mod: modIndex, status: "same" };
    } else {
      const cells = comparison.changedCells(o, m);
      counts.changedRows++;
      for (const cell of cells) {
        if (cell.status === "added") counts.addedCells++;
        else if (cell.status === "removed") counts.removedCells++;
        else counts.changedCells++;
      }
      rows[k] = { orig: origIndex, mod: modIndex, status: "changed", cells };
    }
  }

  const mergesA = new Set(comparedMerges(original?.merges ?? [], leftOut.columns, leftOut.originalRows));
  const mergesB = new Set(comparedMerges(modified?.merges ?? [], leftOut.columns, leftOut.modifiedRows));
  const mergesAdded = [...mergesB].filter((r) => !mergesA.has(r));
  const mergesRemoved = [...mergesA].filter((r) => !mergesB.has(r));
  counts.mergeChanges = mergesAdded.length + mergesRemoved.length;

  return {
    colCount: Math.max(original?.grid.colCount ?? 0, modified?.grid.colCount ?? 0),
    rows,
    counts,
    mergesAdded,
    mergesRemoved,
  };
}
