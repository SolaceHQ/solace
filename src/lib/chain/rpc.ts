import "server-only";
import type { NetworkId } from "@/config/chains";
import { RPC_ENDPOINTS } from "@/config/rpc.server";
import { DataSourceError } from "./errors";
import { Semaphore, sleep } from "@/lib/server/concurrency";
import { chargeRequest, deadlineError, remainingMs, requestSignal } from "@/lib/server/requestContext";
import { acquireUpstream } from "@/lib/server/upstreamBudget";

/**
 * Minimal JSON-RPC client for Robinhood Chain.
 * - Endpoint is resolved server-side (env override, else verified public RPC).
 * - Every call is charged to the current API request and to a global upstream budget.
 * - Concurrency is bounded per network; 429s are retried with backoff, then surfaced.
 * - Fast transient failures (connection dropped, HTTP 5xx, truncated or malformed body)
 *   are retried a bounded number of times with backoff. Timeouts are not retried.
 * - When the API route sets an end-to-end deadline, every attempt, retry, backoff and
 *   budget wait fits inside it, and in-flight fetches are cancelled when it passes.
 * - Upstream error text never reaches clients: it is mapped to fixed messages and
 *   logged server-side with URLs stripped (provider URLs can embed API keys).
 * - An optional operator-configured fallback endpoint ("fallback" role) is used only by
 *   callers that opt in through withRpcFallback, which discloses it in the response.
 */
export type RpcRole = "primary" | "fallback";
const TIMEOUT_MS: Record<RpcRole, number> = { primary: 15_000, fallback: 10_000 };
const MAX_RETRIES = 3;
const MAX_TRANSIENT_RETRIES = 2;
const semaphores = new Map<string, Semaphore>();

export function rpcUrl(network: NetworkId): string {
  const cfg = RPC_ENDPOINTS[network];
  return process.env[cfg.envVar] || cfg.defaultUrl;
}

/** Operator-configured fallback endpoint, or null. https only (plain http allowed for localhost). */
export function fallbackRpcUrl(network: NetworkId): string | null {
  const raw = process.env[RPC_ENDPOINTS[network].fallbackEnvVar]?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(u.hostname)) return null;
    if (raw === rpcUrl(network)) return null;
    return raw;
  } catch {
    return null;
  }
}

function hostOf(url: string | null): string {
  if (!url) return "unknown";
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
}

/** Host only, safe to show to users (never includes API keys in path). */
export function rpcHost(network: NetworkId, role: RpcRole = "primary"): string {
  return hostOf(role === "primary" ? rpcUrl(network) : fallbackRpcUrl(network));
}

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

function sem(key: string) {
  let s = semaphores.get(key);
  if (!s) semaphores.set(key, (s = new Semaphore(Number(process.env.SOLACE_RPC_CONCURRENCY) || 4)));
  return s;
}

/** Upstream allowance key: the fallback is a different provider with its own allowance. */
const budgetKey = (network: NetworkId, role: RpcRole) => (role === "primary" ? network : `${network}:fallback`);

const retryBaseMs = () => Number(process.env.SOLACE_RPC_RETRY_BASE_MS) || 250;

/**
 * Classify a fetch() rejection. Node reports most network failures as TypeError("fetch failed")
 * with the real reason in `cause`; connect/header/body timeouts are timeouts, not outages.
 * Returns only a short code (e.g. ECONNRESET), never a URL or upstream text.
 */
export function classifyFetchFailure(e: unknown): { kind: "timeout" | "network"; cause: string } {
  const err = e as { name?: string; cause?: { code?: unknown; name?: unknown } } | null;
  const code = typeof err?.cause?.code === "string" ? err.cause.code : typeof err?.cause?.name === "string" ? err.cause.name : null;
  const cause = code && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : (err?.name ?? "unknown").slice(0, 40);
  const timeout =
    err?.name === "TimeoutError" || err?.name === "AbortError" || (code !== null && /^UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT$|^ETIMEDOUT$/.test(code));
  return { kind: timeout ? "timeout" : "network", cause };
}

const UNREACHABLE = () => new DataSourceError("UPSTREAM_ERROR", "Could not reach Robinhood Chain RPC.", "rpc", 502);
const TIMED_OUT = () => new DataSourceError("TIMEOUT", "Robinhood Chain RPC did not respond in time.", "rpc", 504);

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

/** Smallest attempt worth starting. With less time left before the request's deadline, it counts as reached. */
export const MIN_ATTEMPT_MS = 250;

/**
 * Signal for one upstream attempt: aborts after `ms`, or as soon as the request's deadline signal
 * fires, cancelling the in-flight fetch and its body read. Timers are plain setTimeout so they can
 * be cleared (no stray timers after the attempt) and controlled in tests.
 */
function attemptSignal(ms: number): { signal: AbortSignal; done: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
  const route = requestSignal();
  const onRoute = () => ctrl.abort(route?.reason);
  if (route?.aborted) onRoute();
  else route?.addEventListener("abort", onRoute, { once: true });
  return {
    signal: ctrl.signal,
    done: () => {
      clearTimeout(timer);
      route?.removeEventListener("abort", onRoute);
    },
  };
}

async function post<T>(network: NetworkId, body: unknown, calls: number, role: RpcRole = "primary"): Promise<T> {
  const url = role === "primary" ? rpcUrl(network) : fallbackRpcUrl(network);
  if (!url) throw new DataSourceError("UNAVAILABLE", "No fallback RPC is configured.", "rpc", 503);
  // Every attempt, retry and wait below is measured against one request-wide deadline (if the route set one).
  const ensureTime = () => {
    if (remainingMs() < MIN_ATTEMPT_MS) throw deadlineError();
  };
  const deadlineAt = () => Date.now() + remainingMs();
  ensureTime();
  chargeRequest(calls);
  const key = budgetKey(network, role);
  await acquireUpstream(key, calls, deadlineAt());
  const s = sem(key);
  let rateRetries = 0;
  let transientRetries = 0;
  /**
   * Bounded retry for a fast transient failure; each retry is charged to the shared upstream allowance.
   * Not attempted when the backoff plus a minimal attempt would not fit before the request's deadline.
   */
  const retryTransient = async (what: string): Promise<boolean> => {
    if (transientRetries >= MAX_TRANSIENT_RETRIES) return false;
    const delay = retryBaseMs() * 2 ** transientRetries + Math.random() * retryBaseMs();
    if (remainingMs() < delay + MIN_ATTEMPT_MS) return false;
    logUpstream(`${role} ${what}`, `retry ${transientRetries + 1}/${MAX_TRANSIENT_RETRIES}`);
    await sleep(delay);
    transientRetries++;
    await acquireUpstream(key, calls, deadlineAt());
    return true;
  };
  for (;;) {
    ensureTime();
    await s.acquire();
    // Queueing for a slot can use up the budget: re-check before sending anything.
    if (remainingMs() < MIN_ATTEMPT_MS) {
      s.release();
      throw deadlineError();
    }
    const attempt = attemptSignal(Math.min(TIMEOUT_MS[role], remainingMs()));
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "solace/0.1" },
        body: JSON.stringify(body),
        signal: attempt.signal,
        cache: "no-store",
      });
      // Reading the body can also fail (connection dropped mid-response): same class as a failed fetch.
      text = await res.text();
    } catch (e) {
      attempt.done();
      s.release();
      // The request's deadline fired and cancelled this fetch: surface it as the classified timeout.
      if (e instanceof DataSourceError) throw e;
      const f = classifyFetchFailure(e);
      logUpstream(`${role} fetch`, `${f.kind} ${f.cause}`);
      if (f.kind === "timeout") throw TIMED_OUT();
      if (await retryTransient("fetch")) continue;
      throw UNREACHABLE();
    }
    attempt.done();
    s.release();
    const rateLimited = res.status === 429 || text.includes('"code":429') || /too many requests/i.test(text.slice(0, 200));
    if (rateLimited) {
      const delay = 400 * 2 ** rateRetries + Math.random() * 200;
      if (rateRetries < MAX_RETRIES && remainingMs() >= delay + MIN_ATTEMPT_MS) {
        await sleep(delay);
        rateRetries++;
        await acquireUpstream(key, calls, deadlineAt());
        continue;
      }
      throw RATE_LIMITED();
    }
    if (!res.ok) {
      logUpstream(`${role} http`, `HTTP ${res.status}`);
      if (res.status >= 500 && (await retryTransient("http"))) continue;
      throw new DataSourceError("UPSTREAM_ERROR", `Robinhood Chain RPC responded with HTTP ${res.status}.`, "rpc");
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      logUpstream(`${role} body`, `malformed JSON (${text.length} bytes)`);
      if (await retryTransient("body")) continue;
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

export async function rpc<T>(network: NetworkId, method: string, params: unknown[] = [], role: RpcRole = "primary"): Promise<T> {
  const r = await post<RpcResponse<T>>(network, { jsonrpc: "2.0", id: idCounter++, method, params }, 1, role);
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
  role: RpcRole = "primary",
): Promise<BatchItem<T>[]> {
  const out: BatchItem<T>[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize);
    const base = idCounter;
    idCounter += chunk.length;
    const body = chunk.map((c, j) => ({ jsonrpc: "2.0", id: base + j, method: c.method, params: c.params }));
    const res = await post<RpcResponse<T>[] | RpcResponse<T>>(network, body, chunk.length, role);
    if (!Array.isArray(res)) {
      unwrap(res, "batch");
      logUpstream(`${role} batch`, "non-array response without an error");
      throw new DataSourceError("UPSTREAM_ERROR", "Robinhood Chain RPC returned an unexpected batch response.", "rpc");
    }
    const byId = new Map(res.map((r) => [r.id, r]));
    chunk.forEach((c, j) => {
      const r = byId.get(base + j);
      if (!r) {
        logUpstream(`${role} ${c.method}`, "missing from batch response");
        return out.push({ ok: false, error: "MISSING_RESPONSE" });
      }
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
