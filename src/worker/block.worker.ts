/// <reference lib="webworker" />
/** Parses blocks of worksheet rows, so one sheet can use several processor cores. */
import { gridTransferables } from "../core/pack";
import { createBlockParser } from "../core/xlsx/sheetBlocks";
import type { BlockReply, BlockRequest } from "./blockProtocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let parse: ReturnType<typeof createBlockParser> | null = null;

function reply(msg: BlockReply, transfer: Transferable[] = []): void {
  scope.postMessage(msg, transfer);
}

scope.onmessage = ({ data: req }: MessageEvent<BlockRequest>) => {
  if (req.type === "context") {
    parse = createBlockParser(req.context);
    return;
  }
  try {
    if (!parse) throw new Error("The block arrived before its workbook context.");
    const block = parse(req.block);
    reply({ type: "parsed", block }, [block.bytes.buffer, ...gridTransferables(block.sheet.grid)]);
  } catch (err) {
    reply({ type: "failed", message: err instanceof Error ? err.message : String(err) });
  }
};
