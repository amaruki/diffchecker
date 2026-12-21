import { useMemo } from "react";
import type { PackedGrid, PackedRows } from "../core/pack";
import type { SheetHits, SheetSearch } from "../worker/protocol";
import { MAX_COLUMN_INDEX } from "./columns";
import { lowerBound } from "./navigation";
import { useWorkerRequest, type RequestState } from "./useWorkerRequest";

const TYPING_PAUSE_MS = 300;
const COLUMNS = MAX_COLUMN_INDEX + 1;
const NO_CELLS = new Int32Array(0);

export type SearchState = RequestState<SheetHits>;

/** Search one sheet pair in the worker after typing pauses. */
export function useSheetSearch(run: (search: SheetSearch) => Promise<SheetHits>, search: SheetSearch): SearchState {
  const { query, origIndex, modIndex, hidden, formulas } = search;
  const request = useMemo(
    () => (query === "" ? null : { query, origIndex, modIndex, hidden, formulas }),
    [query, origIndex, modIndex, hidden, formulas],
  );
  return useWorkerRequest(run, request, TYPING_PAUSE_MS);
}

/** A matching cell position as one sortable number: visible row first, then column. */
export const stopKey = (visibleRow: number, col: number): number => visibleRow * COLUMNS + col;
export const stopAt = (key: number): { visibleRow: number; col: number } => ({ visibleRow: Math.floor(key / COLUMNS), col: key % COLUMNS });

/** Columns of the matching cells in one grid row, ascending. */
function hitColumns(grid: PackedGrid | null, hits: Int32Array, row: number): Int32Array {
  if (!grid || row < 0 || hits.length === 0) return NO_CELLS;
  const from = lowerBound(hits, grid.rowPtr[row]!);
  const to = lowerBound(hits, grid.rowPtr[row + 1]!);
  return from === to ? NO_CELLS : hits.slice(from, to).map((cell) => grid.cols[cell]!);
}

/** Navigation stops in display order. A cell that matches on both sides is one stop. */
export function searchStops(
  hits: SheetHits,
  rows: PackedRows,
  visible: Int32Array,
  left: PackedGrid | null,
  right: PackedGrid | null,
): Float64Array {
  if (hits.original.length + hits.modified.length === 0) return new Float64Array(0);
  const out: number[] = [];
  for (let v = 0; v < visible.length; v++) {
    const k = visible[v]!;
    const a = hitColumns(left, hits.original, rows.orig[k]!);
    const b = hitColumns(right, hits.modified, rows.mod[k]!);
    for (let i = 0, j = 0; i < a.length || j < b.length; ) {
      const col = Math.min(a[i] ?? Infinity, b[j] ?? Infinity);
      out.push(stopKey(v, col));
      if (a[i] === col) i++;
      if (b[j] === col) j++;
    }
  }
  return Float64Array.from(out);
}

export function useSearchStops(
  state: SearchState,
  rows: PackedRows,
  visible: Int32Array,
  left: PackedGrid | null,
  right: PackedGrid | null,
): Float64Array {
  return useMemo(
    () => (state.status === "done" ? searchStops(state.result, rows, visible, left, right) : new Float64Array(0)),
    [state, rows, visible, left, right],
  );
}
