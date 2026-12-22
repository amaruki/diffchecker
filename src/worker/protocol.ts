import type { FilterCondition } from "../core/filterRows";
import type { PackedWorkbook, PackedWorkbookDiff } from "../core/pack";
import type { GridSearch } from "../core/searchGrid";
import type { DiffOptions, WorkbookSide } from "../core/types";

export type Side = WorkbookSide;

/** Sheet positions in each workbook, or -1 when the sheet exists on one side only. */
interface SheetPosition {
  origIndex: number;
  modIndex: number;
}

export interface SheetSearch extends GridSearch, SheetPosition {}

export interface SheetFilter extends SheetPosition {
  /** Not empty. A row must meet all of them. */
  conditions: readonly FilterCondition[];
}

/** Matching cell indexes per side, ascending. */
export interface SheetHits {
  original: Int32Array;
  modified: Int32Array;
}

/** Per side, one entry per row of the sheet: 1 when the row meets the filter. */
export interface SheetRowMasks {
  original: Uint8Array;
  modified: Uint8Array;
}

/**
 * Main thread → worker. `id` correlates the response; the main thread ignores stale ids. A "diff" has
 * no response when a later "diff", "load", "clear" or "swap" arrives before it ends.
 */
export type WorkerRequest =
  | { type: "load"; id: number; side: Side; fileName: string; buffer: ArrayBuffer }
  | { type: "clear"; side: Side }
  | { type: "diff"; id: number; options: DiffOptions }
  | { type: "search"; id: number; search: SheetSearch }
  | { type: "filter"; id: number; filter: SheetFilter }
  /** Exchange the two loaded workbooks. No response: the next diff request follows it in order. */
  | { type: "swap" };

/** Worker → main thread, for the state machine. */
export type WorkerResponse =
  /** Sent when the whole percentage changes. */
  | { type: "load-progress"; id: number; side: Side; percent: number }
  | { type: "loaded"; id: number; side: Side; workbook: PackedWorkbook; parseMs: number }
  | { type: "load-error"; id: number; side: Side; message: string }
  | { type: "diffed"; id: number; diff: PackedWorkbookDiff; diffMs: number }
  | { type: "diff-error"; id: number; message: string };

/** Worker → main thread, for the caller that started the search or filter. */
export type QueryResponse =
  | { type: "searched"; id: number; hits: SheetHits }
  | { type: "filtered"; id: number; rows: SheetRowMasks }
  | { type: "query-error"; id: number; message: string };
