import type { TextDiffOptions, TextInput } from "../text/types";
import type { TextWorkerRequest, TextWorkerResponse } from "./textProtocol";

/**
 * Main-thread handle to the text worker. Every result is stale once a newer request exists, so a
 * request replaces a busy worker, and only the last request is certain to get a response.
 */
export class TextWorkerClient {
  private worker: Worker;
  private nextId = 1;
  /** The request that the worker is busy with. */
  private runningId: number | null = null;

  constructor(
    private readonly onResponse: (msg: TextWorkerResponse) => void,
    private readonly onCrash: (message: string) => void,
  ) {
    this.worker = this.start();
  }

  diff(original: TextInput, modified: TextInput, options: TextDiffOptions): number {
    const id = this.nextId++;
    if (this.runningId !== null) {
      this.worker.terminate();
      this.worker = this.start();
    }
    this.runningId = id;
    const msg: TextWorkerRequest = { type: "diff", id, original, modified, options };
    this.worker.postMessage(msg);
    return id;
  }

  terminate(): void {
    this.worker.terminate();
  }

  private start(): Worker {
    const worker = new Worker(new URL("./text.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<TextWorkerResponse>) => {
      if (data.id !== this.runningId) return;
      this.runningId = null;
      this.onResponse(data);
    };
    worker.onerror = (e: ErrorEvent) => this.onCrash(e.message || "The text diff worker stopped unexpectedly.");
    worker.onmessageerror = () => this.onCrash("The text diff worker sent an unreadable message.");
    return worker;
  }
}
