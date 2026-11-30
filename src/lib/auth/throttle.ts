import "server-only";

/**
 * Brute-force throttle for sign-in, sign-up and reset requests: a sliding window per key (email,
 * client). In memory, so per server instance; it slows guessing, it is not an account lockout.
 */
const hits = new Map<string, number[]>();

export function throttle(key: string, max: number, windowMs: number): { ok: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000)) };
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 10_000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return { ok: true, retryAfterSeconds: 0 };
}

export function resetThrottleForTests() {
  hits.clear();
}
