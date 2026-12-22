import { nextTask } from "./nextTask";

/**
 * A long computation that yields wherever its caller may pause or abandon it. A worker cannot
 * receive a message while it computes, so without these points it would finish every stale request.
 */
export type Steps<T> = Generator<void, T, void>;

/** Longest time between two pauses, apart from a single longer step. */
const PAUSE_AFTER_MS = 30;

/** Run to the end with pauses for incoming messages. Null when `isStale` became true at a pause. */
export async function runWithPauses<T>(steps: Steps<T>, isStale: () => boolean): Promise<{ value: T } | null> {
  let resumed = performance.now();
  while (!isStale()) {
    const step = steps.next();
    if (step.done) return { value: step.value };
    if (performance.now() - resumed > PAUSE_AFTER_MS) {
      await nextTask();
      resumed = performance.now();
    }
  }
  return null;
}
