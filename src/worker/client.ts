import type { DiffOptions } from "../core/types";
import type { QueryResponse, SheetFilter, SheetHits, SheetRowMasks, SheetSearch, Side, WorkerRequest, WorkerResponse } from "./protocol";

/**
 * Main-thread handle to the diff worker. Assigns request ids and forwards every
 * response to one listener; the state machine decides which ids are current. Searches and
 * filters are the exception: they change no shared state, so each returns a promise.
 */
export class DiffWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly queries = new Map<number, { resolve: (msg: QueryResponse) => void; reject: (error: Error) => void }>();

  constructor(onResponse: (msg: WorkerResponse) => void, onCrash: (message: string) => void) {
    this.worker = new Worker(new URL("./diff.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse | QueryResponse>) => {
      const msg = e.data;
      if (msg.type === "searched" || msg.type === "filtered" || msg.type === "query-error") this.settleQuery(msg);
      else onResponse(msg);
    };
    const crash = (message: string): void => {
      this.rejectQueries(message);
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

  async search(search: SheetSearch): Promise<SheetHits> {
    const msg = await this.query((id) => ({ type: "search", id, search }));
    if (msg.type !== "searched") throw new Error(`Unexpected reply to a search: ${msg.type}`);
    return msg.hits;
  }

  async filter(filter: SheetFilter): Promise<SheetRowMasks> {
    const msg = await this.query((id) => ({ type: "filter", id, filter }));
    if (msg.type !== "filtered") throw new Error(`Unexpected reply to a filter: ${msg.type}`);
    return msg.rows;
  }

  /** Call only when the state machine accepted SWAPPED, so both sides stay in step. */
  swap(): void {
    this.post({ type: "swap" });
  }

  terminate(): void {
    this.worker.terminate();
    this.rejectQueries("The comparison engine stopped.");
  }

  /** A stopped worker answers nothing, so its callers would wait forever. */
  private rejectQueries(message: string): void {
    for (const { reject } of this.queries.values()) reject(new Error(message));
    this.queries.clear();
  }

  /** Runs during a comparison, and after every load, clear or swap that came before it. */
  private query(request: (id: number) => WorkerRequest): Promise<QueryResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.queries.set(id, { resolve, reject });
      this.post(request(id));
    });
  }

  private settleQuery(msg: QueryResponse): void {
    const pending = this.queries.get(msg.id);
    this.queries.delete(msg.id);
    if (msg.type === "query-error") pending?.reject(new Error(msg.message));
    else pending?.resolve(msg);
  }

  private post(msg: WorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }
}
