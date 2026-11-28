/**
 * Bounded in-process TTL cache with in-flight de-duplication.
 * Bounded by entry count AND approximate byte size, evicting least recently used,
 * so large values (e.g. 10,000-log wallet windows) cannot exhaust memory.
 * Mined transactions and receipts are immutable, so long TTLs are safe.
 * On serverless hosts this cache is per-instance and best-effort only.
 */
interface Entry<T> {
  value: T;
  expires: number;
  bytes: number;
}

/** Approximate retained size. Strings dominate chain data, so JSON length is a good proxy. */
export function approxBytes(v: unknown): number {
  if (v === null || v === undefined) return 8;
  if (typeof v === "number" || typeof v === "boolean") return 8;
  if (typeof v === "string") return 2 * v.length;
  try {
    return 2 * JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)).length;
  } catch {
    return 1024;
  }
}

export class TtlCache {
  private map = new Map<string, Entry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private bytes = 0;
  constructor(
    private readonly maxEntries = 5000,
    private readonly maxBytes = 64 * 1024 * 1024,
    /** Single values above this are not cached at all. */
    private readonly maxEntryBytes = 8 * 1024 * 1024,
  ) {}

  get size() {
    return { entries: this.map.size, bytes: this.bytes };
  }

  private remove(key: string) {
    const e = this.map.get(key);
    if (!e) return;
    this.bytes -= e.bytes;
    this.map.delete(key);
  }

  get<T>(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expires < Date.now()) {
      this.remove(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, e);
    return e.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    const bytes = approxBytes(value);
    this.remove(key);
    if (bytes > this.maxEntryBytes) return;
    while (this.map.size && (this.map.size >= this.maxEntries || this.bytes + bytes > this.maxBytes)) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.map.set(key, { value, expires: Date.now() + ttlMs, bytes });
    this.bytes += bytes;
  }

  clear(): void {
    this.map.clear();
    this.inflight.clear();
    this.bytes = 0;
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
export const cache = (g.__solaceCache ??= new TtlCache(
  Number(process.env.SOLACE_CACHE_MAX_ENTRIES) || 5000,
  (Number(process.env.SOLACE_CACHE_MAX_MB) || 64) * 1024 * 1024,
));

export const TTL = {
  immutable: 24 * 60 * 60 * 1000,
  tokenMeta: 6 * 60 * 60 * 1000,
  negative: 10 * 60 * 1000,
  short: 5_000,
  head: 2_000,
} as const;
