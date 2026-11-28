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
 */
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

/** Charge additional cost after the fact (may leave the bucket in debt). */
export function chargeExtra(clientKey: string, cost: number): void {
  if (cost <= 0) return;
  bucket(clientKey).tokens -= cost;
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6 = /^[0-9a-f:]{2,45}$/i;
const validIp = (s: string) => IPV4.test(s) || (s.includes(":") && IPV6.test(s));

export function clientKeyFrom(req: Request): string {
  const header = process.env.SOLACE_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!header) return "shared";
  const raw = req.headers.get(header);
  if (!raw) return "shared";
  let ip: string | undefined;
  if (header === "x-forwarded-for") {
    const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
    const hops = Math.max(1, Number(process.env.SOLACE_TRUSTED_PROXY_HOPS) || 1);
    ip = parts[parts.length - hops];
  } else {
    ip = raw.split(",")[0]?.trim();
  }
  return ip && validIp(ip) ? `ip:${ip.toLowerCase()}` : "shared";
}

/** Test hook. */
export function resetRateLimits() {
  buckets.clear();
}
