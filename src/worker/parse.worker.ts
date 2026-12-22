/// <reference lib="webworker" />
/** Parses one workbook for the diff worker, so the two files of a pair can use two processor cores. */
import { workbookTransferables } from "../core/pack";
import { messageOf, parseFile, type ParseReply, type WorkbookFile } from "./parseFile";

const scope = self as unknown as DedicatedWorkerGlobalScope;

function reply(msg: ParseReply, transfer: Transferable[] = []): void {
  scope.postMessage(msg, transfer);
}

scope.onmessage = async (event: MessageEvent<WorkbookFile>) => {
  try {
    const workbook = await parseFile(event.data, (percent) => reply({ type: "progress", percent }));
    reply({ type: "parsed", workbook }, workbookTransferables(workbook));
  } catch (err) {
    reply({ type: "failed", message: messageOf(err) });
  }
};
