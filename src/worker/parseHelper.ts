import type { PackedWorkbook } from "../core/pack";
import { WorkbookParseError } from "../core/xlsx/limits";
import type { ParseReply, WorkbookFile } from "./parseFile";

/** Below this, parsing takes less time than starting a worker. */
const MIN_HELPER_BYTES = 512 * 1024;
/** Above this, two files parse one after the other, because parsing both at once doubles the peak memory. */
const MAX_HELPER_BYTES = 64 * 1024 * 1024;

export function suitsHelper({ buffer }: Pick<WorkbookFile, "buffer">): boolean {
  return buffer.byteLength >= MIN_HELPER_BYTES && buffer.byteLength <= MAX_HELPER_BYTES;
}

/** Same contract as `parseFile`, on another thread. Transfers `file.buffer`; the caller must not use it afterwards. */
export function parseFileInHelper(file: WorkbookFile, onPercent: (percent: number) => void): Promise<PackedWorkbook> {
  const worker = new Worker(new URL("./parse.worker.ts", import.meta.url), { type: "module" });
  return new Promise<PackedWorkbook>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ParseReply>) => {
      if (data.type === "progress") onPercent(data.percent);
      else if (data.type === "parsed") resolve(data.workbook);
      else reject(new WorkbookParseError(data.message));
    };
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      reject(new Error(e.message || "The file reader stopped unexpectedly."));
    };
    worker.onmessageerror = () => reject(new Error("The file reader sent an unreadable message."));
    worker.postMessage(file, [file.buffer]);
  }).finally(() => worker.terminate());
}
