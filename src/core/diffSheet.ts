import { alignByIndex, alignByKey, alignBySequence, type KeyedRowRef, type RowIds, type RowPair } from "./align";
import { ascending } from "./ascending";
import { withoutColumns } from "./hiddenColumns";
import { keyOf } from "./normalize";
import { cellAt } from "./pack";
import { comparePackedRows, type GridRows } from "./packedRows";
import type { RowComparison } from "./rowComparison";
import { withoutRows, type ReducedSheet } from "./setAsideRows";
import { compareRowsBySignature } from "./signatureRows";
import type { AlignedRow, DiffCounts, DiffOptions, SheetData, WorkbookSide } from "./types";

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

/** The remaining rows as rows of the packed grid. Null for a missing sheet; undefined when the sheet is not packed. */
function gridRows(full: SheetData | null, reduced: ReducedSheet | null): GridRows | null | undefined {
  if (!full || !reduced) return null;
  return full.rows.grid && { grid: full.rows.grid, rows: reduced.fullIndex };
}

/** The rows that take part in matching. */
function matchedRows(comparison: RowComparison, side: WorkbookSide, opts: DiffOptions): RowIds {
  const ids = side === "original" ? comparison.originalIds : comparison.modifiedIds;
  const index = ascending(ids.length);
  if (!opts.ignoreEmpty) return { index, id: ids };
  const filled = index.filter((row) => comparison.hasCells(side, row));
  return { index: filled, id: filled.map((row) => ids[row]!) };
}

/** Reads the full sheet, because its packed grid gives one cell without decoding the row. */
function keyedRefs(sheet: SheetData | null, reduced: ReducedSheet | null, index: Int32Array, opts: DiffOptions): KeyedRowRef[] {
  const refs: KeyedRowRef[] = [];
  if (!sheet || !reduced) return refs;
  for (const row of index) refs.push({ index: row, key: keyOf(cellAt(sheet.rows, reduced.fullIndex[row]!, opts.keyColumn), opts) });
  return refs;
}

/**
 * Diff the contents of two sheets. Pass null for a side that does not exist
 * (added or removed sheet); every row of the other side is then added/removed.
 */
export function diffSheetContents(
  origSheet: SheetData | null,
  modSheet: SheetData | null,
  opts: DiffOptions,
  leftOut: LeftOut = NOTHING_LEFT_OUT,
): SheetContentDiff {
  const origRows = origSheet && withoutRows(origSheet, leftOut.originalRows);
  const modRows = modSheet && withoutRows(modSheet, leftOut.modifiedRows);
  const orig = origRows && withoutColumns(origRows.sheet, leftOut.columns);
  const mod = modRows && withoutColumns(modRows.sheet, leftOut.columns);
  const origPacked = gridRows(origSheet, origRows);
  const modPacked = gridRows(modSheet, modRows);
  const comparison =
    origPacked !== undefined && modPacked !== undefined
      ? comparePackedRows(origPacked, modPacked, opts, leftOut.columns)
      : compareRowsBySignature(orig?.rows ?? null, mod?.rows ?? null, opts);
  const { originalIds, modifiedIds } = comparison;
  const a = matchedRows(comparison, "original", opts);
  const b = matchedRows(comparison, "modified", opts);
  const align = (): RowPair[] => {
    switch (opts.rowMatching) {
      case "index":
        return alignByIndex(a.index, b.index);
      case "key":
        return alignByKey(keyedRefs(origSheet, origRows, a.index, opts), keyedRefs(modSheet, modRows, b.index, opts));
      case "aligned":
        return alignBySequence(a, b);
    }
  };
  const pairs = align();
  const counts = emptyCounts();
  const rows: AlignedRow[] = new Array(pairs.length);

  for (let k = 0; k < pairs.length; k++) {
    const { orig: o, mod: m } = pairs[k]!;
    const origIndex = origRows && o !== -1 ? origRows.fullIndex[o]! : -1;
    const modIndex = modRows && m !== -1 ? modRows.fullIndex[m]! : -1;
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

  const mergesA = new Set(orig?.merges ?? []);
  const mergesB = new Set(mod?.merges ?? []);
  const mergesAdded = [...mergesB].filter((r) => !mergesA.has(r));
  const mergesRemoved = [...mergesA].filter((r) => !mergesB.has(r));
  counts.mergeChanges = mergesAdded.length + mergesRemoved.length;

  return {
    colCount: Math.max(orig?.colCount ?? 0, mod?.colCount ?? 0),
    rows,
    counts,
    mergesAdded,
    mergesRemoved,
  };
}
