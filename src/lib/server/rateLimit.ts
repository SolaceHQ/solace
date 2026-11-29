/**
 * Per-client token bucket.
 *
 * Client identity: forwarding headers are client-controlled unless a trusted
 * proxy overwrites them, so Solace only reads a header the operator declares:
 *   SOLACE_CLIENT_IP_HEADER   header set by your edge (e.g. x-real-ip, cf-connecting-ip,
 *                             x-vercel-forwarded-for, or x-forwarded-for)
 *   SOLACE_TRUSTED_PROXY_HOPS for x-forwarded-for only: number of trusted proxies that
 *                             append to the header (default 1). The entry they appended
 *                             is used; anything a client prepended is ignored.
 * Without configuration every client shares one bucket ("shared"). That is safe
 * (no bypass) but strict, so production deployments should set the header.
 *
 * Buckets may go negative: requests are post-charged for the upstream work they
 * caused, and a client in debt is refused until it refills.
 * In-memory: effective per instance; use a shared store when horizontally scaled.
 *
 * On Vercel: SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for (see docs/deployment.md).
 */
import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";

interface Bucket {
  tokens: number;
  updated: number;
}

const buckets = new Map<string, Bucket>();
const cfg = () => ({
  capacity: Number(process.env.SOLACE_RATE_CAPACITY) || 120,
  refill: Number(process.env.SOLACE_RATE_REFILL) || 2,
});

function bucket(key: string): Bucket {
  const { capacity, refill } = cfg();
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: capacity, updated: now };
  b.tokens = Math.min(capacity, b.tokens + ((now - b.updated) / 1000) * refill);
  b.updated = now;
  buckets.set(key, b);
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (now - v.updated > 600_000) buckets.delete(k);
  }
  return b;
}

export function takeToken(clientKey: string, cost = 1): { ok: boolean; retryAfter: number } {
  const b = bucket(clientKey);
  if (b.tokens < cost) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((cost - b.tokens) / cfg().refill)) };
  }
  b.tokens -= cost;
  return { ok: true, retryAfter: 0 };
}

/**
 * Charge additional cost after the fact. The bucket may go into debt, but never by more than one
 * full bucket: a single legitimate request (already bounded by its route's upstream cap) can lock a
 * client out for at most about capacity / refill seconds, never for many minutes.
 */
export function chargeExtra(clientKey: string, cost: number): void {
  if (cost <= 0) return;
  const b = bucket(clientKey);
  b.tokens = Math.max(-cfg().capacity, b.tokens - cost);
}

/**
 * Work classes get separate buckets per client. "live" is the cheap, server-cached polling that keeps
 * dashboards current (network status, latest block, finality); "investigation" is on-demand analysis
 * (wallet scans, transactions, history). An expensive investigation can then never rate-limit the live
 * views, including those of other visitors who share a bucket because no client-IP header is set.
 * Upstream load stays bounded by the global upstream budget either way.
 */
export type RateLane = "live" | "investigation";
export const bucketKey = (client: string, lane: RateLane) => `${client}|${lane}`;

/**
 * Bucket keys never hold a raw IP: a keyed hash with a per-process random salt (the IPv4 space is
 * small, so an unsalted hash would be reversible). Buckets are in-memory and per-process anyway.
 */
const SALT = randomBytes(32);
const ipKey = (ip: string) => `ip:${createHmac("sha256", SALT).update(ip.toLowerCase()).digest("hex").slice(0, 32)}`;

/** One warning per process and reason, never with the header value (it is a client IP). */
const warned = new Set<string>();
function warnOnce(reason: "missing" | "malformed", header: string) {
  if (warned.has(reason)) return;
  warned.add(reason);
  console.warn(`[ratelimit] ${header} is configured but the request's value was ${reason}; using the shared bucket`);
}

/**
 * Client identity for rate limiting. The header NAME comes only from server configuration
 * (SOLACE_CLIENT_IP_HEADER, or the Vercel default above), never from the request. Its VALUE must be
 * exactly one valid IP:
 *  - x-forwarded-for: the entry appended by the trusted proxy (SOLACE_TRUSTED_PROXY_HOPS from the end);
 *  - any other header (x-vercel-forwarded-for, x-real-ip, cf-connecting-ip): a single IP; a list is
 *    treated as malformed, because nothing says which entry would be trustworthy.
 * Absent, empty or malformed values fall back to the shared bucket: strict, but never a bypass.
 */
/**
 * The header to trust: SOLACE_CLIENT_IP_HEADER if set ("none" disables per-client identity); otherwise,
 * only when actually running on Vercel (VERCEL=1, a system variable Vercel sets at runtime),
 * x-vercel-forwarded-for, which Vercel's edge sets and does not let clients spoof. Anywhere else the
 * same header could be client-supplied, so it is ignored and all clients share one bucket.
 */
function trustedHeader(): string | null {
  const configured = process.env.SOLACE_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (configured) return configured === "none" ? null : configured;
  return process.env.VERCEL === "1" ? "x-vercel-forwarded-for" : null;
}

export function clientKeyFrom(req: Request): string {
  const header = trustedHeader();
  if (!header) return "shared";
  const raw = req.headers.get(header)?.trim();
  if (!raw) {
    warnOnce("missing", header);
    return "shared";
  }
  let ip: string | undefined;
  if (header === "x-forwarded-for") {
    const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
    const hops = Math.max(1, Number(process.env.SOLACE_TRUSTED_PROXY_HOPS) || 1);
    ip = parts[parts.length - hops];
  } else {
    ip = raw.includes(",") ? undefined : raw;
  }
  if (!ip || ip.length > 45 || isIP(ip) === 0) {
    warnOnce("malformed", header);
    return "shared";
  }
  return ipKey(ip);
}

/** Test hook. */
export function resetRateLimits() {
  buckets.clear();
  warned.clear();
}
