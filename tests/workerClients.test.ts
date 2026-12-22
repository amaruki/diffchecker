import { afterEach, expect, test } from "bun:test";
import { utils, write } from "xlsx";
import { DEFAULT_OPTIONS } from "../src/core/types";
import { DEFAULT_TEXT_OPTIONS } from "../src/text/types";
import { DiffWorkerClient } from "../src/worker/client";
import type { WorkerResponse } from "../src/worker/protocol";
import { TextWorkerClient } from "../src/worker/textClient";
import type { TextWorkerResponse } from "../src/worker/textProtocol";

/* These run the real workers, because the order of messages is the behavior under test. */

const open: Array<{ terminate(): void }> = [];
afterEach(() => {
  for (const client of open.splice(0)) client.terminate();
});

/** Collects responses, and waits for the first one that passes. */
function inbox<T>() {
  const received: T[] = [];
  let check = () => {};
  return {
    received,
    push(msg: T): void {
      received.push(msg);
      check();
    },
    until: (passes: (msg: T) => boolean) =>
      new Promise<void>((resolve) => {
        check = () => {
          if (received.some(passes)) resolve();
        };
        check();
      }),
  };
}

const fail = (message: string): never => {
  throw new Error(message);
};

/** Large enough that a comparison takes longer than the time between two pauses. */
function workbook(rows: number): ArrayBuffer {
  const book = utils.book_new();
  const cells = Array.from({ length: rows }, (_, r) => [r, `Name ${r}`, `City ${r % 97}`, `Note ${r * 7}`]);
  utils.book_append_sheet(book, utils.aoa_to_sheet(cells), "S");
  return write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

async function loadedClient() {
  const box = inbox<WorkerResponse>();
  const client = new DiffWorkerClient(box.push, fail);
  open.push(client);
  const file = workbook(40_000);
  client.load("original", "a.xlsx", file.slice(0));
  const last = client.load("modified", "b.xlsx", file);
  await box.until((msg) => msg.type === "loaded" && msg.id === last);
  return { client, box };
}

test("a newer comparison replaces the one in progress, and a search does not wait for it", async () => {
  const { client, box } = await loadedClient();
  // Ignoring case makes the worker hash every value again.
  const stale = client.diff({ ...DEFAULT_OPTIONS, ignoreCase: true });
  const current = client.diff({ ...DEFAULT_OPTIONS, ignoreCase: true, trimWhitespace: true });
  let searchedFirst = false;
  const hits = await client.search({ query: "name 39999", hidden: [], formulas: false, origIndex: 0, modIndex: 0 }).then((found) => {
    searchedFirst = !box.received.some((msg) => msg.type === "diffed");
    return found;
  });
  await box.until((msg) => msg.type === "diffed" && msg.id === current);
  expect(hits.original).toHaveLength(1);
  expect(searchedFirst).toBe(true);
  expect(box.received.some((msg) => msg.type === "diffed" && msg.id === stale)).toBe(false);
}, 30_000);

test("clearing a file during a comparison stops it, and the next request sees the change", async () => {
  const { client, box } = await loadedClient();
  const stale = client.diff({ ...DEFAULT_OPTIONS, ignoreCase: true });
  client.clear("modified");
  const next = client.diff(DEFAULT_OPTIONS);
  await box.until((msg) => msg.type === "diff-error" && msg.id === next);
  expect(box.received.some((msg) => msg.type === "diffed" && msg.id === stale)).toBe(false);
}, 30_000);

test("a newer text comparison replaces the one in progress", async () => {
  const box = inbox<TextWorkerResponse>();
  const client = new TextWorkerClient(box.push, fail);
  open.push(client);
  const text = (suffix: string) => ({ name: null, text: Array.from({ length: 200_000 }, (_, i) => `line ${i} ${i % 50 === 0 ? suffix : ""}`).join("\n") });
  client.diff(text("a"), text("b"), DEFAULT_TEXT_OPTIONS);
  const current = client.diff({ name: null, text: "x" }, { name: null, text: "y" }, DEFAULT_TEXT_OPTIONS);
  await box.until((msg) => msg.id === current);
  expect(box.received.map(({ type, id }) => [type, id])).toEqual([["diffed", current]]);
  // The new worker serves later requests too.
  const later = client.diff({ name: null, text: "x" }, { name: null, text: "x" }, DEFAULT_TEXT_OPTIONS);
  await box.until((msg) => msg.id === later);
}, 30_000);
