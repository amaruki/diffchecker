/// <reference lib="webworker" />
/**
 * Parses workbooks and computes diffs off the main thread.
 * Keeps the last parsed workbook per side so option changes re-run only the diff.
 */
import { diffWorkbooks } from "../core/diffWorkbook";
import { filterRows } from "../core/filterRows";
import { HASH_SEED } from "../core/idTable";
import { copyWorkbook, diffTransferables, packWorkbookDiff, workbookTransferables, type PackedGrid, type PackedWorkbook } from "../core/pack";
import { searchGrid } from "../core/searchGrid";
import { runWithPauses } from "../core/steps";
import { messageOf, parseFile } from "./parseFile";
import { parseFileInHelper, suitsHelper } from "./parseHelper";
import type { QueryResponse, Side, WorkerRequest, WorkerResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const books: Partial<Record<Side, PackedWorkbook>> = {};

function reply(msg: WorkerResponse | QueryResponse, transfer: Transferable[] = []): void {
  scope.postMessage(msg, transfer);
}

type LoadRequest = Extract<WorkerRequest, { type: "load" }>;

const reportPercent = ({ id, side }: LoadRequest) => (percent: number) => reply({ type: "load-progress", id, side, percent });

/** Requests that change the loaded workbooks, have arrived and are not finished. */
let openChanges = 0;
/** Counts the requests that make every earlier comparison useless: the main thread ignores its result. */
let comparisonVersion = 0;

/** Start parsing now on a second thread when another file occupies this one. Null when the file must wait its turn. */
function parseAhead(req: LoadRequest): Promise<PackedWorkbook> | null {
  if (openChanges === 0 || !suitsHelper(req)) return null;
  const parsing = parseFileInHelper({ fileName: req.fileName, buffer: req.buffer, hashSeed: HASH_SEED }, reportPercent(req));
  // handleLoad reports a failure when the queue reaches it; until then the rejection would count as unhandled.
  parsing.catch(() => {});
  return parsing;
}

async function handleLoad(req: LoadRequest, ahead: Promise<PackedWorkbook> | null, arrived: number): Promise<void> {
  const started = ahead ? arrived : performance.now();
  // Release the replaced workbook first, so a large file never shares memory with its predecessor.
  delete books[req.side];
  try {
    const wb = await (ahead ?? parseFile({ fileName: req.fileName, buffer: req.buffer, hashSeed: HASH_SEED }, reportPercent(req)));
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

async function handleDiff(req: Extract<WorkerRequest, { type: "diff" }>, version: number): Promise<void> {
  const started = performance.now();
  const { original, modified } = books;
  if (!original || !modified) {
    reply({ type: "diff-error", id: req.id, message: "Both files must be loaded before comparing." });
    return;
  }
  try {
    const run = await runWithPauses(diffWorkbooks(original, modified, req.options), () => version !== comparisonVersion);
    if (!run) return;
    const diff = packWorkbookDiff(run.value);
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

/**
 * Parsing and comparing pause, so requests queue: "clear", "swap" and "diff" rely on every earlier
 * load being finished. A file parsed ahead on the second thread still takes effect in this order.
 */
let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => void | Promise<void>): void {
  // A rejected promise does not reach the main thread's `onerror`; reportError does.
  queue = queue.then(task).catch(reportError);
}

/** Queue a task that changes the loaded workbooks. The comparison in progress stops at its next pause. */
function enqueueChange(task: () => void | Promise<void>): void {
  comparisonVersion++;
  openChanges++;
  enqueue(async () => {
    try {
      await task();
    } finally {
      openChanges--;
    }
  });
}

/** A search or filter only reads the workbooks, so it runs during a comparison, at a pause. */
function runQuery(task: () => void): void {
  if (openChanges === 0) task();
  else enqueue(task);
}

scope.onmessage = ({ data: req }: MessageEvent<WorkerRequest>) => {
  switch (req.type) {
    case "load": {
      const arrived = performance.now();
      const ahead = parseAhead(req);
      enqueueChange(() => handleLoad(req, ahead, arrived));
      break;
    }
    case "clear":
      enqueueChange(() => {
        delete books[req.side];
      });
      break;
    case "swap":
      enqueueChange(handleSwap);
      break;
    case "diff": {
      const version = ++comparisonVersion;
      enqueue(() => handleDiff(req, version));
      break;
    }
    case "search":
      runQuery(() => handleSearch(req));
      break;
    case "filter":
      runQuery(() => handleFilter(req));
      break;
  }
};
