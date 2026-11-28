/**
 * Per-client token bucket protecting the upstream RPC budget.
 * In-memory: effective per instance. Replace with a shared store
 * (e.g. Upstash free tier) if horizontally scaled.
 */
interface Bucket {
  tokens: number;
  updated: number;
}

const buckets = new Map<string, Bucket>();
const CAPACITY = Number(process.env.SOLACE_RATE_CAPACITY) || 60;
const REFILL_PER_SEC = Number(process.env.SOLACE_RATE_REFILL) || 1;

export function takeToken(clientKey: string, cost = 1): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const b = buckets.get(clientKey) ?? { tokens: CAPACITY, updated: now };
  b.tokens = Math.min(CAPACITY, b.tokens + ((now - b.updated) / 1000) * REFILL_PER_SEC);
  b.updated = now;
  if (b.tokens < cost) {
    buckets.set(clientKey, b);
    return { ok: false, retryAfter: Math.ceil((cost - b.tokens) / REFILL_PER_SEC) };
  }
  b.tokens -= cost;
  buckets.set(clientKey, b);
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (now - v.updated > 600_000) buckets.delete(k);
  }
  return { ok: true, retryAfter: 0 };
}

export function clientKeyFrom(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  const ip = fwd?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  return ip.slice(0, 64);
}
