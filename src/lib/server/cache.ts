/**
 * Bounded in-process TTL cache with in-flight de-duplication.
 * Mined transactions and receipts are immutable, so long TTLs are safe.
 * On serverless hosts this cache is per-instance and best-effort only.
 */
interface Entry<T> {
  value: T;
  expires: number;
}

export class TtlCache {
  private map = new Map<string, Entry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  constructor(private readonly maxEntries = 2000) {}

  get<T>(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expires < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // refresh LRU position
    this.map.delete(key);
    this.map.set(key, e);
    return e.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expires: Date.now() + ttlMs });
  }

  async wrap<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.get<T>(key);
    if (hit !== undefined) return hit;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const p = fn()
      .then((v) => {
        if (ttlMs > 0) this.set(key, v, ttlMs);
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}

const g = globalThis as unknown as { __solaceCache?: TtlCache };
export const cache = (g.__solaceCache ??= new TtlCache());

export const TTL = {
  immutable: 24 * 60 * 60 * 1000,
  tokenMeta: 6 * 60 * 60 * 1000,
  short: 5_000,
  head: 2_000,
} as const;
