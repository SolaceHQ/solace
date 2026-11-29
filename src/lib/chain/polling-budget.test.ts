/**
 * Steady-state polling budget. Drives the real API routes with the real per-client limiter
 * (default 120 tokens, 2 tokens/s refill, one shared bucket without a client-IP header) on fake
 * timers, against a fake chain that produces a block every 126 ms like Robinhood Chain mainnet.
 * Each live view polls at the interval the pages use (LIVE_POLL_MS). 30 simulated minutes run in
 * about a second.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_CACHE_MS, LIVE_POLL_MS } from "@/config/polling";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { GET as networkRoute } from "@/app/api/v1/network/route";
import { GET as blockRoute } from "@/app/api/v1/block/[id]/route";

const REFILL_PER_SEC = 2; // rateLimit.ts default
const H0 = 125_000_000;
let blockMs = 126;
let t0 = 0;
let calls: { method: string; params: unknown[] }[] = [];
let providerRateLimited = false;

const head = () => H0 + Math.floor((Date.now() - t0) / blockMs);
function result(method: string, params: unknown[]) {
  if (method === "eth_chainId") return "0x1237";
  if (method === "eth_gasPrice") return "0x989680";
  if (method === "eth_blockNumber") return `0x${head().toString(16)}`;
  if (method === "eth_getBlockReceipts") return [];
  if (method === "eth_getBlockByNumber") {
    const tag = params[0] as string;
    const n = tag === "latest" ? head() : Number.parseInt(tag, 16);
    if (n > head()) return null;
    return {
      number: `0x${n.toString(16)}`,
      hash: `0x${n.toString(16).padStart(64, "0")}`,
      parentHash: `0x${(n - 1).toString(16).padStart(64, "0")}`,
      timestamp: `0x${Math.floor((n * blockMs) / 1000).toString(16)}`,
      gasUsed: "0x5208",
      gasLimit: "0x1c9c380",
      miner: "0x" + "00".repeat(20),
      transactions: [],
    };
  }
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t0 = Date.now();
  blockMs = 126;
  calls = [];
  providerRateLimited = false;
  delete process.env.SOLACE_RPC_URL_MAINNET;
  delete process.env.SOLACE_RPC_FALLBACK_URL_MAINNET;
  delete process.env.SOLACE_RATE_CAPACITY;
  delete process.env.SOLACE_RATE_REFILL;
  cache.clear();
  resetUpstreamBudget();
  resetRateLimits();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const items: { id: number; method: string; params: unknown[] }[] = Array.isArray(body) ? body : [body];
    if (providerRateLimited) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too Many Requests" } }), { status: 429 });
    calls.push(...items.map((i) => ({ method: i.method, params: i.params })));
    const out = items.map((i) => ({ jsonrpc: "2.0", id: i.id, result: result(i.method, i.params) }));
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type View = { route: "network" | "latest"; everyMs: number };
const OVERVIEW: View[] = [
  { route: "network", everyMs: LIVE_POLL_MS.network },
  { route: "latest", everyMs: LIVE_POLL_MS.latestBlock },
];
const TRANSACTIONS: View[] = [{ route: "latest", everyMs: LIVE_POLL_MS.latestBlock }];
const BLOCKS: View[] = [{ route: "network", everyMs: LIVE_POLL_MS.network }];

const call = (v: View) => {
  if (v.route === "network") return networkRoute(new Request("http://localhost/api/v1/network?network=mainnet"));
  return blockRoute(new Request("http://localhost/api/v1/block/latest?network=mainnet"), { params: Promise.resolve({ id: "latest" }) } as never);
};

/** Poll every view on its own timer (staggered start, like independently opened tabs) and account the limiter cost. */
async function simulate(views: View[], minutes: number) {
  let tokens = 0;
  const statuses: number[] = [];
  const next = views.map((_, i) => i * 1_337);
  const end = minutes * 60_000;
  for (let t = 0; t < end; t += 250) {
    for (let i = 0; i < views.length; i++) {
      if (t < next[i]) continue;
      next[i] += views[i].everyMs;
      const res = await call(views[i]);
      statuses.push(res.status);
      if (res.status !== 429) tokens += Math.max(views[i].route === "latest" ? 2 : 1, Number(res.headers.get("x-solace-upstream-calls") ?? 0));
    }
    await vi.advanceTimersByTimeAsync(250);
  }
  const secs = end / 1000;
  return { tokensPerSec: tokens / secs, upstreamPerSec: calls.length / secs, limited: statuses.filter((s) => s === 429).length, ok: statuses.filter((s) => s === 200).length };
}

describe("normal polling does not self-rate-limit", () => {
  const scenarios: [string, View[], number][] = [
    // [name, views, max share of the limiter's refill rate]
    ["Overview alone", OVERVIEW, 0.6],
    ["Transactions alone", TRANSACTIONS, 0.25],
    ["Blocks alone", BLOCKS, 0.5],
    ["Overview + Transactions visible together", [...OVERVIEW, ...TRANSACTIONS], 0.7],
    ["Overview + Transactions + Blocks visible together", [...OVERVIEW, ...TRANSACTIONS, ...BLOCKS], 0.75],
    ["two browsers on Overview (one shared bucket)", [...OVERVIEW, ...OVERVIEW], 0.75],
  ];
  it.each(scenarios)("%s: 30 simulated minutes, no 429, cost within budget", async (name, views, maxShare) => {
    const r = await simulate(views, 30);
    process.stdout.write(`[budget] ${name}: ${r.tokensPerSec.toFixed(2)} tokens/s (${Math.round((r.tokensPerSec / REFILL_PER_SEC) * 100)}% of refill), ${r.upstreamPerSec.toFixed(2)} upstream calls/s, ${r.limited} rate-limited\n`);
    expect(r.limited).toBe(0);
    expect(r.ok).toBeGreaterThan(0);
    expect(r.tokensPerSec).toBeLessThanOrEqual(REFILL_PER_SEC * maxShare);
  });
});

describe("request shape", () => {
  it("identical concurrent requests share one upstream fetch", async () => {
    const [a, b, c] = await Promise.all([call(TRANSACTIONS[0]), call(TRANSACTIONS[0]), call(OVERVIEW[1])]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(calls.filter((c) => c.method === "eth_getBlockByNumber" && c.params[0] === "latest")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "eth_getBlockReceipts")).toHaveLength(1);
  });

  it("the latest-block view costs 2 calls (no separate eth_blockNumber)", async () => {
    const res = await call(TRANSACTIONS[0]);
    expect(res.headers.get("x-solace-upstream-calls")).toBe("2");
    expect(calls.map((c) => c.method)).toEqual(["eth_getBlockByNumber", "eth_getBlockReceipts"]);
  });

  it("after the first load, the recent-blocks window fetches only blocks it does not already hold", async () => {
    blockMs = 2_000; // a slow chain makes the overlap visible
    await call(BLOCKS[0]);
    const first = calls.filter((c) => c.method === "eth_getBlockByNumber" && c.params[0] !== "latest").length;
    expect(first).toBe(23 + 1); // 23 window blocks + the block-time anchor
    calls = [];
    await vi.advanceTimersByTimeAsync(LIVE_CACHE_MS.recentBlocks + 1); // the window has expired; 15 new blocks
    await call(BLOCKS[0]);
    const windowFetches = calls.filter((c) => c.method === "eth_getBlockByNumber" && c.params[0] !== "latest");
    // Only the 15 new blocks are read (14 below the new head, which comes from the head read); no anchor re-read.
    expect(windowFetches).toHaveLength(14);
  });

  it("a cached recent-blocks window is labelled with its own head and retrieval time", async () => {
    const first = await (await call(BLOCKS[0])).json();
    await vi.advanceTimersByTimeAsync(LIVE_CACHE_MS.networkHead + 1);
    const second = await (await call(BLOCKS[0])).json();
    expect(second.head).toBeGreaterThan(first.head);
    expect(second.recentBlocksHead).toBe(first.head);
    expect(second.recentBlocksFetchedAt).toBe(first.recentBlocksFetchedAt);
    expect(Date.parse(second.fetchedAt)).toBeGreaterThan(Date.parse(second.recentBlocksFetchedAt));
    expect(second.recentBlocks[0].number).toBe(second.recentBlocksHead);
  });
});

describe("genuine provider rate limits stay explicit", () => {
  it("a provider 429 surfaces as RATE_LIMITED (not data), and the next refresh recovers", async () => {
    providerRateLimited = true;
    const p = call(OVERVIEW[0]);
    await vi.advanceTimersByTimeAsync(5_000); // bounded 429 backoff: 0.4 + 0.8 + 1.6 s (+ jitter)
    const res = await p;
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "RATE_LIMITED", message: "Robinhood Chain RPC rate limit reached. Retry shortly." } });
    providerRateLimited = false;
    const ok = await call(OVERVIEW[0]);
    expect(ok.status).toBe(200);
  });
});
