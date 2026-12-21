import type { PackedWorkbook, PackedWorkbookDiff } from "../core/pack";
import type { GridSearch } from "../core/searchGrid";
import type { DiffOptions, WorkbookSide } from "../core/types";

export type Side = WorkbookSide;

/** Sheet positions in each workbook, or -1 when the sheet exists on one side only. */
export interface SheetSearch extends GridSearch {
  origIndex: number;
  modIndex: number;
}

/** Matching cell indexes per side, ascending. */
export interface SheetHits {
  original: Int32Array;
  modified: Int32Array;
}

/** Main thread → worker. `id` correlates the response; the main thread ignores stale ids. */
export type WorkerRequest =
  | { type: "load"; id: number; side: Side; fileName: string; buffer: ArrayBuffer }
  | { type: "clear"; side: Side }
  | { type: "diff"; id: number; options: DiffOptions }
  | { type: "search"; id: number; search: SheetSearch }
  /** Exchange the two loaded workbooks. No response: the next diff request follows it in order. */
  | { type: "swap" };

/** Worker → main thread, for the state machine. */
export type WorkerResponse =
  | { type: "loaded"; id: number; side: Side; workbook: PackedWorkbook; parseMs: number }
  | { type: "load-error"; id: number; side: Side; message: string }
  | { type: "diffed"; id: number; diff: PackedWorkbookDiff; diffMs: number }
  | { type: "diff-error"; id: number; message: string };

/** Worker → main thread, for the caller that started the search. */
export type SearchResponse =
  | { type: "searched"; id: number; hits: SheetHits }
  | { type: "search-error"; id: number; message: string };
