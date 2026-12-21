import { useEffect, useRef, useState } from "react";

export type RequestState<Result> =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; result: Result }
  | { status: "failed"; error: string };

/**
 * Run `request` in the worker and follow its state; null means there is nothing to run. Pass a
 * memoized request: a new object starts a new run. It starts after `delayMs`, and waits for the
 * one in progress, so quick changes on a large sheet cannot fill the worker's queue with stale work.
 */
export function useWorkerRequest<Request, Result>(
  run: (request: Request) => Promise<Result>,
  request: Request | null,
  delayMs: number,
): RequestState<Result> {
  const [state, setState] = useState<RequestState<Result>>({ status: "idle" });
  const inProgress = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (request === null) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "running" });
    let stale = false;
    const start = async () => {
      await inProgress.current;
      if (stale) return;
      const outcome = run(request).then(
        (result): RequestState<Result> => ({ status: "done", result }),
        (error: Error): RequestState<Result> => ({ status: "failed", error: error.message }),
      );
      inProgress.current = outcome;
      const next = await outcome;
      if (!stale) setState(next);
    };
    const timer = setTimeout(() => void start(), delayMs);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [run, request, delayMs]);

  return state;
}
