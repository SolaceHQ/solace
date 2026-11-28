import "server-only";
import type { NetworkId } from "@/config/chains";
import { RPC_ENDPOINTS } from "@/config/rpc.server";
import { DataSourceError } from "./errors";
import { Semaphore, sleep } from "@/lib/server/concurrency";

/**
 * Minimal JSON-RPC client for Robinhood Chain.
 * - Endpoint is resolved server-side (env override, else verified public RPC).
 * - Concurrency is bounded per network to stay inside public rate limits.
 * - 429 responses are retried with exponential backoff, then surfaced as
 *   RATE_LIMITED. Nothing is ever substituted for a failed call.
 */
const TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;
const semaphores: Partial<Record<NetworkId, Semaphore>> = {};

export function rpcUrl(network: NetworkId): string {
  const cfg = RPC_ENDPOINTS[network];
  return process.env[cfg.envVar] || cfg.defaultUrl;
}

/** Host only, safe to show to users (never includes API keys in path). */
export function rpcHost(network: NetworkId): string {
  try {
    return new URL(rpcUrl(network)).host;
  } catch {
    return "unknown";
  }
}

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

function sem(network: NetworkId) {
  return (semaphores[network] ??= new Semaphore(Number(process.env.SOLACE_RPC_CONCURRENCY) || 4));
}

let idCounter = 1;

async function post<T>(network: NetworkId, body: unknown): Promise<T> {
  const url = rpcUrl(network);
  const s = sem(network);
  for (let attempt = 0; ; attempt++) {
    await s.acquire();
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (e) {
      s.release();
      const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new DataSourceError(
        timeout ? "TIMEOUT" : "UPSTREAM_ERROR",
        timeout ? "Robinhood Chain RPC did not respond in time." : "Could not reach Robinhood Chain RPC.",
        "rpc",
        timeout ? 504 : 502,
      );
    }
    s.release();
    const text = await res.text();
    const rateLimited = res.status === 429 || text.includes('"code":429') || /too many requests/i.test(text.slice(0, 200));
    if (rateLimited) {
      if (attempt < MAX_RETRIES) {
        await sleep(400 * 2 ** attempt + Math.random() * 200);
        continue;
      }
      throw new DataSourceError("RATE_LIMITED", "Robinhood Chain RPC rate limit reached. Retry shortly.", "rpc", 429);
    }
    if (!res.ok) {
      throw new DataSourceError("UPSTREAM_ERROR", `RPC responded with HTTP ${res.status}.`, "rpc");
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new DataSourceError("UPSTREAM_ERROR", "RPC returned a malformed response.", "rpc");
    }
  }
}

function unwrap<T>(r: RpcResponse<T>, method: string): T {
  if (r.error) {
    if (r.error.code === 429) {
      throw new DataSourceError("RATE_LIMITED", "Robinhood Chain RPC rate limit reached. Retry shortly.", "rpc", 429);
    }
    if (/query spans|exceeds limit/i.test(r.error.message)) {
      throw new DataSourceError("RANGE_TOO_LARGE", r.error.message, "rpc", 422);
    }
    if (/historical state|not available/i.test(r.error.message)) {
      throw new DataSourceError("UNAVAILABLE", `${method}: ${r.error.message}`, "rpc", 422);
    }
    throw new DataSourceError("UPSTREAM_ERROR", `${method} failed: ${r.error.message}`, "rpc");
  }
  return r.result as T;
}

export async function rpc<T>(network: NetworkId, method: string, params: unknown[] = []): Promise<T> {
  const r = await post<RpcResponse<T>>(network, { jsonrpc: "2.0", id: idCounter++, method, params });
  return unwrap(r, method);
}

/**
 * Batched calls. Each element resolves independently so one failing call
 * (e.g. a token without symbol()) does not poison the batch.
 */
export async function rpcBatch<T = unknown>(
  network: NetworkId,
  calls: { method: string; params: unknown[] }[],
  chunkSize = 20,
): Promise<({ ok: true; value: T } | { ok: false; error: string })[]> {
  const out: ({ ok: true; value: T } | { ok: false; error: string })[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize);
    const base = idCounter;
    idCounter += chunk.length;
    const body = chunk.map((c, j) => ({ jsonrpc: "2.0", id: base + j, method: c.method, params: c.params }));
    const res = await post<RpcResponse<T>[] | RpcResponse<T>>(network, body);
    if (!Array.isArray(res)) {
      // Some providers reply with a single error object for the whole batch.
      unwrap(res, "batch");
      throw new DataSourceError("UPSTREAM_ERROR", "Unexpected batch response.", "rpc");
    }
    const byId = new Map(res.map((r) => [r.id, r]));
    chunk.forEach((c, j) => {
      const r = byId.get(base + j);
      if (!r) return out.push({ ok: false, error: "missing response" });
      if (r.error) {
        if (r.error.code === 429) {
          throw new DataSourceError("RATE_LIMITED", "Robinhood Chain RPC rate limit reached. Retry shortly.", "rpc", 429);
        }
        return out.push({ ok: false, error: r.error.message });
      }
      out.push({ ok: true, value: r.result as T });
    });
  }
  return out;
}
