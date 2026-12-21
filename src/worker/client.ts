import type { DiffOptions } from "../core/types";
import type { SearchResponse, SheetHits, SheetSearch, Side, WorkerRequest, WorkerResponse } from "./protocol";

/**
 * Main-thread handle to the diff worker. Assigns request ids and forwards every
 * response to one listener; the state machine decides which ids are current. Searches are
 * the exception: they change no shared state, so each returns a promise to its caller.
 */
export class DiffWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly searches = new Map<number, { resolve: (hits: SheetHits) => void; reject: (error: Error) => void }>();

  constructor(onResponse: (msg: WorkerResponse) => void, onCrash: (message: string) => void) {
    this.worker = new Worker(new URL("./diff.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse | SearchResponse>) => {
      const msg = e.data;
      if (msg.type === "searched" || msg.type === "search-error") this.settleSearch(msg);
      else onResponse(msg);
    };
    const crash = (message: string): void => {
      this.rejectSearches(message);
      onCrash(message);
    };
    this.worker.onerror = (e: ErrorEvent) => crash(e.message || "The diff worker stopped unexpectedly.");
    this.worker.onmessageerror = () => crash("The diff worker sent an unreadable message.");
  }

  /** Transfers `buffer` to the worker; the caller must not use it afterwards. */
  load(side: Side, fileName: string, buffer: ArrayBuffer): number {
    const id = this.nextId++;
    this.post({ type: "load", id, side, fileName, buffer }, [buffer]);
    return id;
  }

  /** Release the worker's retained workbook for `side`. */
  clear(side: Side): void {
    this.post({ type: "clear", side });
  }

  diff(options: DiffOptions): number {
    const id = this.nextId++;
    this.post({ type: "diff", id, options });
    return id;
  }

  /** Runs after every earlier request, so a search during a comparison waits for it. */
  search(search: SheetSearch): Promise<SheetHits> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.searches.set(id, { resolve, reject });
      this.post({ type: "search", id, search });
    });
  }

  /** Call only when the state machine accepted SWAPPED, so both sides stay in step. */
  swap(): void {
    this.post({ type: "swap" });
  }

  terminate(): void {
    this.worker.terminate();
    this.rejectSearches("The comparison engine stopped.");
  }

  /** A stopped worker answers nothing, so its callers would wait forever. */
  private rejectSearches(message: string): void {
    for (const { reject } of this.searches.values()) reject(new Error(message));
    this.searches.clear();
  }

  private settleSearch(msg: SearchResponse): void {
    const pending = this.searches.get(msg.id);
    this.searches.delete(msg.id);
    if (msg.type === "searched") pending?.resolve(msg.hits);
    else pending?.reject(new Error(msg.message));
  }

  private post(msg: WorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }
}
