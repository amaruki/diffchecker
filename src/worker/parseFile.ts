import type { PackedWorkbook } from "../core/pack";
import { parseWorkbook } from "../core/parse";
import { WorkbookParseError } from "../core/xlsx/limits";
import { openBlockPool } from "./blockPool";

export interface WorkbookFile {
  fileName: string;
  buffer: ArrayBuffer;
  /** HASH_SEED of the thread that will compare the workbook. */
  hashSeed: number;
}

/** Helper worker → diff worker. The request is the WorkbookFile itself. */
export type ParseReply =
  | { type: "progress"; percent: number }
  | { type: "parsed"; workbook: PackedWorkbook }
  | { type: "failed"; message: string };

export function messageOf(err: unknown): string {
  if (err instanceof WorkbookParseError) return err.message;
  return `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
}

/** Parse in the current thread. Calls `onPercent` only when the whole percentage changes. */
export function parseFile({ buffer, fileName, hashSeed }: WorkbookFile, onPercent: (percent: number) => void): Promise<PackedWorkbook> {
  let reported = -1;
  const report = (fraction: number): void => {
    const percent = Math.floor(fraction * 100);
    if (percent === reported) return;
    reported = percent;
    onPercent(percent);
  };
  report(0);
  return parseWorkbook(buffer, fileName, report, (workbook, largestPart) => openBlockPool({ ...workbook, hashSeed }, largestPart));
}
