/**
 * Route-wide deadline for live reads. Primary attempts, retries, the fallback's chain-id check and
 * fallback reads all share one budget that ends before the browser's 30 s timeout. Runs on fake
 * timers: hanging upstreams cost no real time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { LIVE_ROUTE_DEADLINE_MS } from "@/lib/server/api";
import { CLIENT_TIMEOUT_MS } from "@/lib/client/useApi";
import { GET as networkRoute } from "@/app/api/v1/network/route";
import { GET as blockRoute } from "@/app/api/v1/block/[id]/route";

const ENV = { ...process.env };
const PRIMARY = "rpc.mainnet.chain.robinhood.com";
const FALLBACK = "fallback.example";
const HEAD = 2_000_000;

/** How a host answers one request: immediately, after a delay, with HTTP 503 after a delay, or never (until aborted). */
type Behaviour = { kind: "answer"; afterMs?: number } | { kind: "http503"; afterMs: number } | { kind: "hang" };
type Rule = (methods: string[]) => Behaviour;
interface Fetch {
  host: string;
  methods: string[];
  startedAt: number;
  signal: AbortSignal;
}
let rules: Record<string, Rule>;
let fetches: Fetch[];
let t0: number;

const hex = (n: number) => `0x${n.toString(16)}`;
function result(method: string, params: unknown[]) {
  if (method === "eth_chainId") return "0x1237";
  if (method === "eth_gasPrice") return "0x989680";
  if (method === "eth_blockNumber") return hex(HEAD);
  if (method === "eth_getBlockReceipts") return [];
  if (method === "eth_getBlockByNumber") {
    const tag = params[0] as string;
    const n = tag === "latest" ? HEAD : Number.parseInt(tag, 16);
    return { number: hex(n), hash: `0x${n.toString(16).padStart(64, "0")}`, parentHash: `0x${(n - 1).toString(16).padStart(64, "0")}`, timestamp: hex(1_700_000_000 + n), gasUsed: "0x0", gasLimit: "0x1", miner: "0x" + "00".repeat(20), transactions: [] };
  }
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t0 = Date.now();
  process.env.SOLACE_RPC_RETRY_BASE_MS = "1";
  delete process.env.SOLACE_RPC_URL_MAINNET;
  delete process.env.SOLACE_RPC_FALLBACK_URL_MAINNET;
  cache.clear();
  resetUpstreamBudget();
  resetRateLimits();
  fetches = [];
  rules = { [PRIMARY]: () => ({ kind: "answer" }), [FALLBACK]: () => ({ kind: "answer" }) };
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const host = new URL(url).host;
    const body = JSON.parse(String(init.body));
    const items: { id: number; method: string; params: unknown[] }[] = Array.isArray(body) ? body : [body];
    const signal = init.signal!;
    fetches.push({ host, methods: items.map((i) => i.method), startedAt: Date.now() - t0, signal });
    const b = rules[host](items.map((i) => i.method));
    return new Promise<Response>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      if (b.kind === "hang") return;
      setTimeout(() => {
        if (b.kind === "http503") return resolve(new Response("bad gateway", { status: 503 }));
        const out = items.map((i) => ({ jsonrpc: "2.0", id: i.id, result: result(i.method, i.params) }));
        resolve(new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { status: 200 }));
      }, b.afterMs ?? 0);
    });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const enableFallback = () => (process.env.SOLACE_RPC_FALLBACK_URL_MAINNET = `https://${FALLBACK}/rpc`);

/** Start a route call and record when (in fake time) it answered. */
function timed(p: Promise<Response>) {
  const out: { res?: Response; at?: number } = {};
  void p.then((res) => Object.assign(out, { res, at: Date.now() - t0 }));
  return out;
}
const network = () => timed(networkRoute(new Request("http://localhost/api/v1/network?network=mainnet")));
const block = (id: string) =>
  timed(blockRoute(new Request(`http://localhost/api/v1/block/${id}?network=mainnet`), { params: Promise.resolve({ id }) } as never));

/** No fetch may still be live once the route has answered, and none may start afterwards. */
async function expectNoBackgroundWork() {
  const count = fetches.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetches.length).toBe(count);
  expect(fetches.every((f) => f.signal.aborted || f.startedAt < LIVE_ROUTE_DEADLINE_MS)).toBe(true);
  expect(fetches.filter((f) => f.startedAt >= LIVE_ROUTE_DEADLINE_MS)).toEqual([]);
}

describe("route-wide deadline", () => {
  it("sits below the browser client's timeout with a safety margin", () => {
    expect(LIVE_ROUTE_DEADLINE_MS).toBeLessThanOrEqual(CLIENT_TIMEOUT_MS - 5_000);
  });

  it("primary timeout + hanging fallback chain check: a classified TIMEOUT by the deadline, every fetch cancelled", async () => {
    enableFallback();
    rules[PRIMARY] = () => ({ kind: "hang" });
    rules[FALLBACK] = () => ({ kind: "hang" });
    const r = network();
    await vi.advanceTimersByTimeAsync(LIVE_ROUTE_DEADLINE_MS);
    expect(r.at).toBeDefined();
    expect(r.at!).toBeLessThanOrEqual(LIVE_ROUTE_DEADLINE_MS);
    expect(r.res!.status).toBe(504);
    expect((await r.res!.json()).error).toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/did not respond in time/) });
    // The primary had its full 15 s attempt; the fallback chain check got only what was left.
    expect(fetches.map((f) => [f.host, f.methods[0], f.startedAt])).toEqual([
      [PRIMARY, "eth_chainId", 0],
      [FALLBACK, "eth_chainId", 15_000],
    ]);
    expect(fetches.every((f) => f.signal.aborted)).toBe(true);
    await expectNoBackgroundWork();
  });

  it("slow chain check then hanging fallback read: the read gets the remaining budget, not a fresh 10 s", async () => {
    enableFallback();
    rules[PRIMARY] = () => ({ kind: "hang" });
    rules[FALLBACK] = (m) => (m[0] === "eth_chainId" && m.length === 1 ? { kind: "answer", afterMs: 5_000 } : { kind: "hang" });
    const r = network();
    // Without the shared deadline this would end at 15 + 5 + 10 = 30 s, when the browser has already given up.
    await vi.advanceTimersByTimeAsync(LIVE_ROUTE_DEADLINE_MS);
    expect(r.at!).toBeLessThanOrEqual(LIVE_ROUTE_DEADLINE_MS);
    expect(r.res!.status).toBe(504);
    expect((await r.res!.json()).error.code).toBe("TIMEOUT");
    expect(fetches.filter((f) => f.host === FALLBACK).map((f) => f.startedAt)).toEqual([15_000, 20_000]);
    await expectNoBackgroundWork();
  });

  it("primary timeout + healthy fallback: served by the fallback, disclosed, well inside the deadline", async () => {
    enableFallback();
    rules[PRIMARY] = () => ({ kind: "hang" });
    const r = network();
    await vi.advanceTimersByTimeAsync(15_050);
    expect(r.at!).toBeGreaterThanOrEqual(15_000);
    expect(r.at!).toBeLessThan(15_050);
    expect(r.res!.status).toBe(200);
    expect(await r.res!.json()).toMatchObject({ sourceRole: "fallback", fallbackReason: "TIMEOUT", rpcHost: FALLBACK });
    await expectNoBackgroundWork();
  });

  it("when the primary uses up the budget, the fallback is not started", async () => {
    enableFallback();
    // eth_blockNumber answers after 12 s; the block read then hangs and is capped at the 13 s left.
    rules[PRIMARY] = (m) => (m[0] === "eth_blockNumber" ? { kind: "answer", afterMs: 12_000 } : { kind: "hang" });
    // A numeric block: eth_blockNumber first, then the block read ("latest" reads the block directly).
    const r = block(String(HEAD - 5));
    await vi.advanceTimersByTimeAsync(LIVE_ROUTE_DEADLINE_MS);
    expect(r.at!).toBeLessThanOrEqual(LIVE_ROUTE_DEADLINE_MS);
    expect(r.res!.status).toBe(504);
    expect(fetches.filter((f) => f.host === FALLBACK)).toEqual([]);
    await expectNoBackgroundWork();
  });

  it("a retry that would not fit before the deadline is not attempted", async () => {
    // eth_blockNumber answers at 10 s; the block read fails with 503 at 24.8 s, leaving 200 ms: too little for a retry.
    rules[PRIMARY] = (m) => (m[0] === "eth_blockNumber" ? { kind: "answer", afterMs: 10_000 } : { kind: "http503", afterMs: 14_800 });
    // A numeric block: eth_blockNumber first, then the block read ("latest" reads the block directly).
    const r = block(String(HEAD - 5));
    await vi.advanceTimersByTimeAsync(LIVE_ROUTE_DEADLINE_MS);
    expect(r.at!).toBe(LIVE_ROUTE_DEADLINE_MS - 200);
    expect(r.res!.status).toBe(502);
    expect((await r.res!.json()).error).toEqual({ code: "UPSTREAM_ERROR", message: "Robinhood Chain RPC responded with HTTP 503." });
    expect(fetches.map((f) => f.methods[0])).toEqual(["eth_blockNumber", "eth_getBlockByNumber"]);
    await expectNoBackgroundWork();
  });

  it("an early transient failure is still retried within the budget", async () => {
    let n = 0;
    rules[PRIMARY] = () => (++n === 1 ? { kind: "http503", afterMs: 100 } : { kind: "answer" });
    const r = network();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.res!.status).toBe(200);
    expect(await r.res!.json()).toMatchObject({ sourceRole: "primary", head: HEAD });
  });
});
