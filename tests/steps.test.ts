import { expect, test } from "bun:test";
import { runWithPauses, type Steps } from "../src/core/steps";

function* busy(ms: number): Steps<string> {
  const end = performance.now() + ms;
  while (performance.now() < end) yield;
  return "done";
}

test("a message arrives during a run, and the run ends with its result", async () => {
  const { port1, port2 } = new MessageChannel();
  const events: string[] = [];
  port1.onmessage = () => {
    events.push("message");
    port1.close();
  };
  port2.postMessage(null);
  const result = await runWithPauses(busy(150), () => false);
  events.push(result!.value);
  expect(events).toEqual(["message", "done"]);
});

test("a run that became stale stops at the next pause", async () => {
  let isStale = false;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    isStale = true;
    port1.close();
  };
  port2.postMessage(null);
  const start = performance.now();
  expect(await runWithPauses(busy(10_000), () => isStale)).toBeNull();
  expect(performance.now() - start).toBeLessThan(2000);
});
