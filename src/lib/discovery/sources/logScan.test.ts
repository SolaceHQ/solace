import { describe, expect, it } from "vitest";
import { DataSourceError } from "@/lib/chain/errors";
import { describeGaps, scanLogRange, type ScanOptions } from "./logScan";

const TIMEOUT = () => new DataSourceError("TIMEOUT", "Robinhood Chain RPC did not respond in time.", "rpc", 504);
const TOO_LARGE = () => new DataSourceError("RANGE_TOO_LARGE", "The requested block range exceeds what the RPC allows in one query.", "rpc", 422);
const RATE = () => new DataSourceError("RATE_LIMITED", "Robinhood Chain RPC rate limit reached. Retry shortly.", "rpc", 429);

/** A fake RPC: one "log" per 100 blocks, so results show exactly which ranges were read. */
function fakeRpc(fail: (lo: number, hi: number, n: number) => Error | null) {
  const calls: [number, number][] = [];
  const query = async (lo: number, hi: number) => {
    calls.push([lo, hi]);
    const e = fail(lo, hi, calls.length);
    if (e) throw e;
    const out: number[] = [];
    for (let b = Math.ceil(lo / 100) * 100; b <= hi; b += 100) out.push(b);
    return out;
  };
  return { query, calls };
}
const opts = (o: Partial<ScanOptions> = {}): ScanOptions => ({ span: 10_000, minSpan: 1_000, budget: { left: 24 }, remainingMs: () => Infinity, ...o });
const every = (lo: number, hi: number) => Array.from({ length: Math.floor(hi / 100) - Math.ceil(lo / 100) + 1 }, (_, i) => (Math.ceil(lo / 100) + i) * 100);

describe("historical log scans: smaller-range retries", () => {
  it("reads the range in spans, oldest first, with no retry when nothing fails", async () => {
    const rpc = fakeRpc(() => null);
    const r = await scanLogRange(rpc.query, 0, 24_999, opts());
    expect(rpc.calls).toEqual([[0, 9_999], [10_000, 19_999], [20_000, 24_999]]);
    expect(r).toMatchObject({ gaps: [], queries: 3, splits: 0 });
    expect(r.items).toEqual(every(0, 24_999));
  });

  it("a timed-out range is split in half and both halves retried: complete, in order", async () => {
    const rpc = fakeRpc((lo, hi) => (hi - lo + 1 > 5_000 ? TIMEOUT() : null));
    const budget = { left: 24 };
    const r = await scanLogRange(rpc.query, 0, 9_999, opts({ budget }));
    expect(rpc.calls).toEqual([[0, 9_999], [0, 4_999], [5_000, 9_999]]);
    expect(r).toMatchObject({ gaps: [], queries: 3, splits: 1 });
    expect(r.items).toEqual(every(0, 9_999));
    expect(budget.left).toBe(22);
  });

  it("a range the RPC calls too large is split as deep as needed", async () => {
    const rpc = fakeRpc((lo, hi) => (hi - lo + 1 > 2_500 ? TOO_LARGE() : null));
    const r = await scanLogRange(rpc.query, 0, 9_999, opts());
    expect(r.gaps).toEqual([]);
    expect(r.splits).toBe(3);
    expect(r.items).toEqual(every(0, 9_999));
  });

  it("retry exhaustion at the smallest span: the unread range is one gap, the rest is kept", async () => {
    // Blocks 10,000–19,999 always time out; the spans around them answer.
    const rpc = fakeRpc((lo, hi) => (hi >= 10_000 && lo <= 19_999 ? TIMEOUT() : null));
    const r = await scanLogRange(rpc.query, 0, 29_999, opts({ budget: { left: 100 } }));
    expect(r.gaps).toEqual([{ fromBlock: 10_000, toBlock: 19_999, reason: "the RPC timed out, also on the smallest range Solace retries (1,000 blocks)" }]);
    expect(r.items).toEqual([...every(0, 9_999), ...every(20_000, 29_999)]);
    // Bounded: 10,000 → 5,000 → 2,500 → 1,250 → 625 (not split further).
    expect(r.queries).toBe(3 + 2 + 4 + 8 + 16);
  });

  it("retry exhaustion of the allowance: partial evidence kept, the rest reported as a gap", async () => {
    // The right half keeps timing out; one split is allowed.
    const rpc = fakeRpc((lo, hi) => (hi > 4_999 ? TIMEOUT() : null));
    const budget = { left: 2 };
    const r = await scanLogRange(rpc.query, 0, 9_999, opts({ budget }));
    expect(r.items).toEqual(every(0, 4_999));
    expect(r.gaps).toEqual([{ fromBlock: 5_000, toBlock: 9_999, reason: "the RPC timed out and the investigation's allowance for smaller-range retries was used up" }]);
    expect(budget.left).toBe(0);
  });

  it("the allowance is shared: a later scan of the same investigation gets no extra retries", async () => {
    const budget = { left: 2 };
    const slow = fakeRpc((lo, hi) => (hi - lo + 1 > 5_000 ? TIMEOUT() : null));
    await scanLogRange(slow.query, 0, 9_999, opts({ budget }));
    const again = fakeRpc((lo, hi) => (hi - lo + 1 > 5_000 ? TIMEOUT() : null));
    const r = await scanLogRange(again.query, 0, 9_999, opts({ budget }));
    expect(again.calls).toHaveLength(1);
    expect(r.gaps).toHaveLength(1);
  });

  it("the investigation's deadline is never answered with more queries", async () => {
    let left = 10_000;
    // The first query uses up the time; the RPC client then reports the deadline as TIMEOUT.
    const rpc = fakeRpc(() => ((left = 0), TIMEOUT()));
    const r = await scanLogRange(rpc.query, 0, 29_999, opts({ remainingMs: () => left }));
    expect(rpc.calls).toHaveLength(1);
    expect(r.splits).toBe(0);
    expect(r.gaps).toEqual([
      { fromBlock: 0, toBlock: 9_999, reason: "the investigation's time limit was reached" },
      { fromBlock: 10_000, toBlock: 29_999, reason: "the investigation's time limit was reached before this range was read" },
    ]);
  });

  it("a rate limit, the query cap or an unknown failure is not retried with more queries", async () => {
    for (const [err, reason] of [
      [RATE(), "the RPC's rate limit was still reached after backing off"],
      [new DataSourceError("REQUEST_TOO_EXPENSIVE", "x", "solace", 422), "the investigation reached its limit of upstream queries"],
      [new Error("socket hang up: https://secret.example/key"), "the RPC request failed"],
    ] as const) {
      const rpc = fakeRpc(() => err);
      const r = await scanLogRange(rpc.query, 0, 9_999, opts());
      expect(rpc.calls).toHaveLength(1);
      expect(r.gaps).toEqual([{ fromBlock: 0, toBlock: 9_999, reason }]);
    }
  });

  it("names unread ranges for people", () => {
    expect(describeGaps([{ fromBlock: 1_000, toBlock: 2_000, reason: "" }])).toBe("blocks 1,000–2,000");
    expect(describeGaps([1, 2, 3].map((i) => ({ fromBlock: i * 10, toBlock: i * 10 + 5, reason: "" })))).toBe("blocks 10–15, 20–25 and 30–35");
    expect(describeGaps([1, 2, 3, 4, 5].map((i) => ({ fromBlock: i, toBlock: i + 1, reason: "" })))).toBe("blocks 1–2, 2–3, 3–4 and 2 more ranges");
  });
});
