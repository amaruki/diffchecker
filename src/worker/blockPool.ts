import { BLOCK_BYTES, inThisThread, type BlockContext, type BlockParsers, type ParsedBlock, type SheetBlock } from "../core/xlsx/sheetBlocks";
import type { BlockReply, BlockRequest } from "./blockProtocol";

/** Below this, parsing takes less time than starting the workers. */
const MIN_PART_BYTES = 12 * 1024 * 1024;
/** More workers than this mostly wait for the thread that inflates the file. */
const MAX_WORKERS = 6;
/** Every worker holds a copy of the shared strings; this bounds the copies of one file together. */
const MAX_COPIED_BYTES = 128 * 1024 * 1024;

interface Job {
  block: SheetBlock;
  resolve(block: ParsedBlock): void;
  reject(err: Error): void;
}

/** Parses in this thread when the workbook or the device gains nothing from more. The two files of a pair share the cores. */
export function openBlockPool(context: BlockContext, largestPart: number): BlockParsers {
  if (largestPart < MIN_PART_BYTES) return inThisThread(context);
  const affordable = Math.floor(MAX_COPIED_BYTES / Math.max(1, context.text.bytes.length));
  const count = Math.min(MAX_WORKERS, affordable, Math.floor(navigator.hardwareConcurrency / 2));
  if (count < 2) return inThisThread(context);

  const waiting: Job[] = [];
  const idle: Worker[] = [];
  const active = new Map<Worker, Job>();
  let failure: Error | null = null;

  const post = (worker: Worker, req: BlockRequest, transfer: Transferable[] = []): void => worker.postMessage(req, transfer);
  const next = (): void => {
    while (idle.length > 0 && waiting.length > 0) {
      const worker = idle.pop()!;
      const job = waiting.shift()!;
      active.set(worker, job);
      post(worker, { type: "block", block: job.block }, [job.block.bytes.buffer]);
    }
  };
  /** A worker that stopped cannot answer, so every open block fails and the sheet is read without the pool. */
  const stop = (message: string): void => {
    failure = new Error(message);
    for (const job of [...active.values(), ...waiting.splice(0)]) job.reject(failure);
    active.clear();
  };

  const workers = Array.from({ length: count }, () => {
    const worker = new Worker(new URL("./block.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<BlockReply>) => {
      const job = active.get(worker);
      active.delete(worker);
      idle.push(worker);
      if (data.type === "parsed") job?.resolve(data.block);
      else job?.reject(new Error(data.message));
      next();
    };
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      stop(e.message || "A block worker stopped unexpectedly.");
    };
    worker.onmessageerror = () => stop("A block worker sent an unreadable message.");
    post(worker, { type: "context", context });
    return worker;
  });
  idle.push(...workers);

  return {
    parallel: count,
    blockBytes: BLOCK_BYTES,
    parse: (block) =>
      new Promise((resolve, reject) => {
        if (failure) {
          reject(failure);
          return;
        }
        waiting.push({ block, resolve, reject });
        next();
      }),
    close: () => {
      for (const worker of workers) worker.terminate();
    },
  };
}
