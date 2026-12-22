/// <reference lib="webworker" />
/**
 * Parses workbooks and computes diffs off the main thread.
 * Keeps the last parsed workbook per side so option changes re-run only the diff.
 */
import { diffWorkbooks } from "../core/diffWorkbook";
import { filterRows } from "../core/filterRows";
import { copyWorkbook, diffTransferables, packWorkbookDiff, viewWorkbook, workbookTransferables, type PackedGrid, type PackedWorkbook } from "../core/pack";
import { parseWorkbook } from "../core/parse";
import { searchGrid } from "../core/searchGrid";
import { WorkbookParseError } from "../core/xlsx/limits";
import type { QueryResponse, Side, WorkerRequest, WorkerResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const books: Partial<Record<Side, PackedWorkbook>> = {};

function reply(msg: WorkerResponse | QueryResponse, transfer: Transferable[] = []): void {
  scope.postMessage(msg, transfer);
}

function messageOf(err: unknown): string {
  if (err instanceof WorkbookParseError) return err.message;
  return `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
}

async function handleLoad(req: Extract<WorkerRequest, { type: "load" }>): Promise<void> {
  const started = performance.now();
  // Release the replaced workbook first, so a large file never shares memory with its predecessor.
  delete books[req.side];
  let reported = -1;
  const report = (fraction: number): void => {
    const percent = Math.floor(fraction * 100);
    if (percent === reported) return;
    reported = percent;
    reply({ type: "load-progress", id: req.id, side: req.side, percent });
  };
  try {
    report(0);
    const wb = await parseWorkbook(req.buffer, req.fileName, report);
    books[req.side] = wb;
    const copy = copyWorkbook(wb);
    reply(
      { type: "loaded", id: req.id, side: req.side, workbook: copy, parseMs: performance.now() - started },
      workbookTransferables(copy),
    );
  } catch (err) {
    delete books[req.side];
    reply({ type: "load-error", id: req.id, side: req.side, message: messageOf(err) });
  }
}

function handleDiff(req: Extract<WorkerRequest, { type: "diff" }>): void {
  const started = performance.now();
  const { original, modified } = books;
  if (!original || !modified) {
    reply({ type: "diff-error", id: req.id, message: "Both files must be loaded before comparing." });
    return;
  }
  try {
    const diff = packWorkbookDiff(diffWorkbooks(viewWorkbook(original), viewWorkbook(modified), req.options));
    reply({ type: "diffed", id: req.id, diff, diffMs: performance.now() - started }, diffTransferables(diff));
  } catch (err) {
    reply({ type: "diff-error", id: req.id, message: messageOf(err) });
  }
}

/** Null when the side has no such sheet. */
const gridOf = (side: Side, index: number): PackedGrid | null => books[side]?.sheets[index]?.grid ?? null;

function handleSearch({ id, search }: Extract<WorkerRequest, { type: "search" }>): void {
  try {
    const hitsIn = (grid: PackedGrid | null) => (grid ? searchGrid(grid, search) : new Int32Array(0));
    const original = hitsIn(gridOf("original", search.origIndex));
    const modified = hitsIn(gridOf("modified", search.modIndex));
    reply({ type: "searched", id, hits: { original, modified } }, [original.buffer, modified.buffer]);
  } catch (err) {
    reply({ type: "query-error", id, message: messageOf(err) });
  }
}

function handleFilter({ id, filter }: Extract<WorkerRequest, { type: "filter" }>): void {
  try {
    const rowsIn = (grid: PackedGrid | null) => (grid ? filterRows(grid, filter.conditions) : new Uint8Array(0));
    const original = rowsIn(gridOf("original", filter.origIndex));
    const modified = rowsIn(gridOf("modified", filter.modIndex));
    reply({ type: "filtered", id, rows: { original, modified } }, [original.buffer, modified.buffer]);
  } catch (err) {
    reply({ type: "query-error", id, message: messageOf(err) });
  }
}

function handleSwap(): void {
  const { original, modified } = books;
  books.original = modified;
  books.modified = original;
  if (!books.original) delete books.original;
  if (!books.modified) delete books.modified;
}

async function handle(req: WorkerRequest): Promise<void> {
  switch (req.type) {
    case "load":
      await handleLoad(req);
      break;
    case "clear":
      delete books[req.side];
      break;
    case "diff":
      handleDiff(req);
      break;
    case "search":
      handleSearch(req);
      break;
    case "filter":
      handleFilter(req);
      break;
    case "swap":
      handleSwap();
      break;
  }
}

/**
 * Parsing is asynchronous, so requests queue: "clear", "swap" and "diff" rely on every earlier
 * load being finished, and parsing one file at a time halves the peak memory of a large pair.
 */
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  // A rejected promise does not reach the main thread's `onerror`; reportError does.
  queue = queue.then(() => handle(event.data)).catch(reportError);
};
