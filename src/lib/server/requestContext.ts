import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { DataSourceError } from "@/lib/chain/errors";

/**
 * Per-request upstream accounting. Every JSON-RPC call made while serving an
 * API request is counted here, so a single request can never fan out beyond
 * its cap, and the client is charged for the upstream work it actually caused.
 */
export interface RequestBudget {
  calls: number;
  cap: number;
  /** Absolute end-to-end deadline (ms since epoch) for all upstream work of this request; Infinity when none. */
  deadline: number;
  /** Aborted at the deadline; every upstream fetch of this request listens to it. */
  signal: AbortSignal;
}

const als = new AsyncLocalStorage<RequestBudget>();

/** Timeout error used when a request's end-to-end deadline is reached. Same class as an upstream timeout. */
export const deadlineError = () => new DataSourceError("TIMEOUT", "Robinhood Chain RPC did not respond in time.", "rpc", 504);

/**
 * Run fn with an upstream-call cap and, optionally, an end-to-end deadline. At the deadline the
 * request's signal aborts (cancelling in-flight upstream fetches) and `expired` rejects with a
 * classified TIMEOUT, so the caller can answer before the browser's own timeout. Call `clear`
 * when the request finishes.
 */
export function runWithBudget<T>(
  cap: number,
  fn: () => Promise<T>,
  deadlineMs?: number,
): { budget: RequestBudget; result: Promise<T>; expired: Promise<never>; clear: () => void } {
  const ctrl = new AbortController();
  const budget: RequestBudget = { calls: 0, cap, deadline: deadlineMs ? Date.now() + deadlineMs : Infinity, signal: ctrl.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    if (!deadlineMs) return;
    timer = setTimeout(() => {
      const e = deadlineError();
      ctrl.abort(e);
      reject(e);
    }, deadlineMs);
  });
  expired.catch(() => {});
  const result = als.run(budget, fn);
  return { budget, result, expired, clear: () => clearTimeout(timer) };
}

/** Milliseconds left before the current request's deadline (Infinity outside a request or without one). */
export function remainingMs(): number {
  const b = als.getStore();
  return b ? b.deadline - Date.now() : Infinity;
}

/** The current request's deadline signal, if any. */
export function requestSignal(): AbortSignal | undefined {
  return als.getStore()?.signal;
}

/** Count n upstream calls against the current request. Outside a request (scripts, tests) it is a no-op. */
export function chargeRequest(n: number): void {
  const b = als.getStore();
  if (!b) return;
  b.calls += n;
  if (b.calls > b.cap) {
    throw new DataSourceError(
      "REQUEST_TOO_EXPENSIVE",
      "This request needs more upstream chain queries than Solace allows per request. Narrow the scope (for example fewer wallet windows) and retry.",
      "solace",
      422,
    );
  }
}
