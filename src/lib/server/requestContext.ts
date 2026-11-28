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
}

const als = new AsyncLocalStorage<RequestBudget>();

export function runWithBudget<T>(cap: number, fn: () => Promise<T>): { budget: RequestBudget; result: Promise<T> } {
  const budget: RequestBudget = { calls: 0, cap };
  return { budget, result: als.run(budget, fn) };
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
