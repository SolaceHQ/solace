import "server-only";
import type { NetworkId } from "@/config/chains";
import { RPC_ENDPOINTS } from "@/config/rpc.server";
import { DataSourceError } from "./errors";
import { Semaphore, sleep } from "@/lib/server/concurrency";
import { chargeRequest } from "@/lib/server/requestContext";
import { acquireUpstream } from "@/lib/server/upstreamBudget";

/**
 * Minimal JSON-RPC client for Robinhood Chain.
 * - Endpoint is resolved server-side (env override, else verified public RPC).
 * - Every call is charged to the current API request and to a global upstream budget.
 * - Concurrency is bounded per network; 429s are retried with backoff, then surfaced.
 * - Upstream error text never reaches clients: it is mapped to fixed messages and
 *   logged server-side with URLs stripped (provider URLs can embed API keys).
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

const RATE_LIMITED = () => new DataSourceError("RATE_LIMITED", "Robinhood Chain RPC rate limit reached. Retry shortly.", "rpc", 429);

/** Strip URLs and long tokens before logging upstream text. */
export function sanitizeForLog(msg: string): string {
  return msg
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .slice(0, 200);
}

function logUpstream(method: string, msg: string) {
  console.warn(`[rpc] ${method}: ${sanitizeForLog(msg)}`);
}

async function post<T>(network: NetworkId, body: unknown, calls: number): Promise<T> {
  chargeRequest(calls);
  await acquireUpstream(network, calls);
  const url = rpcUrl(network);
  const s = sem(network);
  for (let attempt = 0; ; attempt++) {
    await s.acquire();
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "solace/0.1" },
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
      throw RATE_LIMITED();
    }
    if (!res.ok) {
      logUpstream("http", `HTTP ${res.status}`);
      throw new DataSourceError("UPSTREAM_ERROR", `Robinhood Chain RPC responded with HTTP ${res.status}.`, "rpc");
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new DataSourceError("UPSTREAM_ERROR", "Robinhood Chain RPC returned a malformed response.", "rpc");
    }
  }
}

/** Map an upstream JSON-RPC error to a typed error with a fixed, safe public message. */
export function mapRpcError(method: string, err: { code: number; message: string }): DataSourceError {
  if (err.code === 429) return RATE_LIMITED();
  // A contract revert is an answer, not an infrastructure failure (e.g. NodeInterface "no batch yet").
  if (/execution reverted/i.test(err.message ?? "")) return new DataSourceError("EXECUTION_REVERTED", `The call to ${method} reverted.`, "rpc", 422);
  logUpstream(method, err.message ?? "");
  if (/query spans|exceeds limit/i.test(err.message)) {
    return new DataSourceError("RANGE_TOO_LARGE", "The requested block range exceeds what the RPC allows in one query.", "rpc", 422);
  }
  if (/historical state|not available|missing trie node/i.test(err.message)) {
    return new DataSourceError("UNAVAILABLE", "The RPC does not have the historical state needed for this query.", "rpc", 422);
  }
  return new DataSourceError("UPSTREAM_ERROR", `The RPC rejected ${method}.`, "rpc");
}

function unwrap<T>(r: RpcResponse<T>, method: string): T {
  if (r.error) throw mapRpcError(method, r.error);
  return r.result as T;
}

export async function rpc<T>(network: NetworkId, method: string, params: unknown[] = []): Promise<T> {
  const r = await post<RpcResponse<T>>(network, { jsonrpc: "2.0", id: idCounter++, method, params }, 1);
  return unwrap(r, method);
}

export type BatchItem<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Batched calls. Each element resolves independently so one failing call
 * (e.g. a token without symbol()) does not poison the batch. Per-item errors
 * carry only the mapped error code, never upstream text.
 */
export async function rpcBatch<T = unknown>(
  network: NetworkId,
  calls: { method: string; params: unknown[] }[],
  chunkSize = 20,
): Promise<BatchItem<T>[]> {
  const out: BatchItem<T>[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize);
    const base = idCounter;
    idCounter += chunk.length;
    const body = chunk.map((c, j) => ({ jsonrpc: "2.0", id: base + j, method: c.method, params: c.params }));
    const res = await post<RpcResponse<T>[] | RpcResponse<T>>(network, body, chunk.length);
    if (!Array.isArray(res)) {
      unwrap(res, "batch");
      throw new DataSourceError("UPSTREAM_ERROR", "Robinhood Chain RPC returned an unexpected batch response.", "rpc");
    }
    const byId = new Map(res.map((r) => [r.id, r]));
    chunk.forEach((c, j) => {
      const r = byId.get(base + j);
      if (!r) return out.push({ ok: false, error: "MISSING_RESPONSE" });
      if (r.error) {
        const mapped = mapRpcError(c.method, r.error);
        if (mapped.code === "RATE_LIMITED") throw mapped;
        return out.push({ ok: false, error: mapped.code });
      }
      out.push({ ok: true, value: r.result as T });
    });
  }
  return out;
}
