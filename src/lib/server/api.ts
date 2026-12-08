import "server-only";
import { z } from "zod";
import { isDataSourceError } from "@/lib/chain/errors";
import { bucketKey, chargeExtra, clientKeyFrom, takeToken, type RateLane } from "./rateLimit";
import { runWithBudget } from "./requestContext";
import { networkSchema } from "@/lib/validation";
import type { NetworkId } from "@/config/chains";
import { logError } from "@/lib/server/logError";

export interface ApiError {
  error: { code: string; message: string; retryAfterSeconds?: number };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });

export interface HandleOptions {
  /** Tokens charged up front (covers cheap/invalid requests). */
  cost: number;
  /** Hard cap on upstream JSON-RPC calls this request may make. */
  maxUpstreamCalls: number;
  /**
   * End-to-end deadline for all upstream work (primary, retries, fallback). When it passes,
   * in-flight upstream fetches are cancelled and a classified TIMEOUT is returned.
   */
  deadlineMs?: number;
  /** Rate-limit bucket class (default "investigation"); see RateLane. */
  lane?: RateLane;
}

/**
 * Deadline for live routes: below the browser client's 30 s timeout (CLIENT_TIMEOUT_MS), with a
 * 5 s margin for the response to reach and render in the browser.
 */
export const LIVE_ROUTE_DEADLINE_MS = 25_000;

/**
 * Shared handler:
 * - per-client rate limit, charged up front and post-charged for actual upstream calls
 * - per-request cap on upstream calls (amplification guard)
 * - input validation and typed error mapping; stack traces and upstream text never leave the server
 */
export async function handle(req: Request, opts: HandleOptions, fn: (network: NetworkId) => Promise<unknown>): Promise<Response> {
  const client = bucketKey(clientKeyFrom(req), opts.lane ?? "investigation");
  const rl = takeToken(client, opts.cost);
  if (!rl.ok) {
    const s = rl.retryAfter;
    return json(
      { error: { code: "RATE_LIMITED", message: `Too many requests from this client. Try again in ${s} second${s === 1 ? "" : "s"}.`, retryAfterSeconds: s } },
      429,
      { "retry-after": String(s) },
    );
  }
  const { budget, result, expired, clear } = runWithBudget(
    opts.maxUpstreamCalls,
    async () => {
      const url = new URL(req.url);
      const network = networkSchema.parse(url.searchParams.get("network") ?? undefined);
      return fn(network);
    },
    opts.deadlineMs,
  );
  // If the deadline wins the race, the work's own (aborted) rejection must not go unhandled.
  result.catch(() => {});
  try {
    return json(await Promise.race([result, expired]), 200, { "x-solace-upstream-calls": String(budget.calls) });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return json({ error: { code: "INVALID_INPUT", message: e.issues[0]?.message ?? "Invalid input." } }, 400);
    }
    if (isDataSourceError(e)) {
      if (e.status >= 500) console.warn(`[api] ${new URL(req.url).pathname.split("/").slice(0, 4).join("/")} ${e.code}`);
      return json({ error: { code: e.code, message: e.message } }, e.status, e.status === 503 ? { "retry-after": "3" } : {});
    }
    logError("[api] unexpected error", e);
    return json({ error: { code: "INTERNAL", message: "Unexpected server error." } }, 500);
  } finally {
    clear();
    // Post-charge: one token per upstream call beyond what the up-front cost covered.
    chargeExtra(client, budget.calls - opts.cost);
  }
}
