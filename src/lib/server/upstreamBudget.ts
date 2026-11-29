import "server-only";
import { DataSourceError } from "@/lib/chain/errors";
import { sleep } from "./concurrency";

/**
 * Global token bucket on upstream JSON-RPC calls per network. All clients share
 * one upstream allowance (one server IP against a rate-limited public RPC), so
 * this protects everyone from a single heavy client. Waits briefly, then fails
 * fast with UPSTREAM_BUSY instead of queueing unboundedly.
 */
const conf = () => ({
  rate: Number(process.env.SOLACE_UPSTREAM_RPS) || 25,
  burst: Number(process.env.SOLACE_UPSTREAM_BURST) || 100,
  maxWaitMs: Number(process.env.SOLACE_UPSTREAM_MAX_WAIT_MS) || 2_000,
});

const buckets = new Map<string, { tokens: number; updated: number }>();

function refill(key: string) {
  const { rate: RATE, burst: BURST } = conf();
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: BURST, updated: now };
  b.tokens = Math.min(BURST, b.tokens + ((now - b.updated) / 1000) * RATE);
  b.updated = now;
  buckets.set(key, b);
  return b;
}

/**
 * @param requestDeadline absolute end of the calling request's deadline (Infinity when none).
 *   Waiting never extends past it; if it is what stops the wait, the failure is a TIMEOUT.
 */
export async function acquireUpstream(key: string, n: number, requestDeadline = Infinity): Promise<void> {
  const { rate: RATE, burst: BURST, maxWaitMs } = conf();
  const cost = Math.min(n, BURST);
  const busyDeadline = Date.now() + maxWaitMs;
  const deadline = Math.min(busyDeadline, requestDeadline);
  for (;;) {
    const b = refill(key);
    if (b.tokens >= cost) {
      b.tokens -= cost;
      return;
    }
    const waitMs = Math.ceil(((cost - b.tokens) / RATE) * 1000);
    if (Date.now() + waitMs > deadline) {
      if (requestDeadline < busyDeadline) throw new DataSourceError("TIMEOUT", "Robinhood Chain RPC did not respond in time.", "rpc", 504);
      throw new DataSourceError("UPSTREAM_BUSY", "Solace is at its upstream chain query capacity. Retry in a few seconds.", "solace", 503);
    }
    await sleep(Math.min(waitMs, 250));
  }
}

/** Test hook. */
export function resetUpstreamBudget() {
  buckets.clear();
}
