import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CuBudget } from "./budget";
import { alchemyArchiveState, alchemyStatus, alchemyTransferHistory, resetAlchemyState } from "./alchemy";
import { transferHistorySource } from "./resolve";
import { cache } from "@/lib/server/cache";

const ENV = { ...process.env };
const URL_ = "https://robinhood-mainnet.g.alchemy.com/v2";
const transfer = (over: Record<string, unknown> = {}) => ({
  uniqueId: "0xaa:internal:0_1", hash: "0x" + "ab".repeat(32), blockNum: "0x10", from: "0x" + "11".repeat(20), to: "0x" + "22".repeat(20),
  category: "internal", rawContract: { value: "0x0de0b6b3a7640000", address: null, decimal: "0x12" }, metadata: { blockTimestamp: "2026-11-28T00:00:00.000Z" }, ...over,
});
type Reply = { status?: number; body: unknown };
function stub(replies: Reply[] | ((n: number) => Reply)) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = typeof replies === "function" ? replies(calls.length) : replies[Math.min(calls.length - 1, replies.length - 1)];
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }));
  return calls;
}

beforeEach(() => {
  process.env.SOLACE_ALCHEMY_URL_MAINNET = URL_;
  delete process.env.SOLACE_ALCHEMY_KEY;
  resetAlchemyState();
  cache.clear();
});
afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("compute-unit budget", () => {
  it("reserves before spending and refuses calls that would exceed the daily or monthly cap", () => {
    let now = new Date("2026-11-28T10:00:00Z");
    const b = new CuBudget(300, 500, () => now);
    expect(b.reserve(120)).toBe(true);
    expect(b.reserve(120)).toBe(true);
    expect(b.reserve(120)).toBe(false); // 360 > daily 300
    now = new Date("2026-11-29T00:00:01Z"); // new day
    expect(b.reserve(120)).toBe(true);
    expect(b.reserve(120)).toBe(true); // month at 480
    expect(b.reserve(120)).toBe(false); // 600 > monthly 500
    now = new Date("2026-12-01T00:00:01Z"); // new month
    expect(b.reserve(120)).toBe(true);
  });
});

describe("Alchemy adapter: availability and configuration", () => {
  it("is absent when not configured, so callers use the public RPC", () => {
    delete process.env.SOLACE_ALCHEMY_URL_MAINNET;
    expect(transferHistorySource("mainnet", 100)).toBeNull();
    expect(alchemyStatus("mainnet")).toEqual({ configured: false });
  });
  it("rejects non-https configuration (except localhost for tests)", () => {
    process.env.SOLACE_ALCHEMY_URL_MAINNET = "http://evil.example/v2";
    expect(transferHistorySource("mainnet", 100)).toBeNull();
  });
  it("normalizes records and sends the key only as a bearer header, never in the URL", async () => {
    process.env.SOLACE_ALCHEMY_KEY = "test-key-123";
    const calls = stub([{ body: { jsonrpc: "2.0", id: 1, result: { transfers: [transfer(), transfer({ uniqueId: "0xbb:erc20", category: "erc20", rawContract: { value: "0x05", address: "0x" + "33".repeat(20), decimal: "0x6" } })] } } }]);
    const r = await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toHaveLength(1); // erc20 filtered out of the internal-only query
    expect(r.data[0]).toMatchObject({ category: "internal", amount: "1000000000000000000", token: null, traceAddress: "0_1", blockNumber: 16 });
    expect(calls[0].url).toBe(URL_);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer test-key-123");
  });
  it("caches immutable block results (one upstream call for repeated reads)", async () => {
    const calls = stub([{ body: { jsonrpc: "2.0", id: 1, result: { transfers: [transfer()] } } }]);
    const src = alchemyTransferHistory("mainnet", 1000)!;
    await src.internalTransfersInBlock(16);
    await src.internalTransfersInBlock(16);
    expect(calls).toHaveLength(1);
  });
});

describe("Alchemy adapter: failure modes fall back with a reason", () => {
  it("retries a 429 once, then succeeds", async () => {
    const calls = stub((n) => (n === 1 ? { status: 429, body: { error: "rate" } } : { body: { jsonrpc: "2.0", id: 1, result: { transfers: [] } } }));
    const r = await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16);
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it("persistent 429 becomes rate-limited", async () => {
    stub([{ status: 429, body: { error: "rate" } }]);
    const r = await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16);
    expect(r).toMatchObject({ ok: false, reason: "rate-limited" });
  });
  it("malformed responses are discarded, never passed through", async () => {
    stub([{ body: { jsonrpc: "2.0", id: 1, result: { transfers: [transfer({ from: "not-an-address" })] } } }]);
    expect(await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16)).toMatchObject({ ok: false, reason: "malformed-response" });
    stub([{ body: "<html>gateway</html>" }]);
    expect(await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(17)).toMatchObject({ ok: false });
    stub([{ body: { jsonrpc: "2.0", id: 1, result: "0xzz" } }]);
    expect(await alchemyArchiveState("mainnet")!.balance(("0x" + "11".repeat(20)) as `0x${string}`, 5)).toMatchObject({ ok: false, reason: "malformed-response" });
  });
  it("HTTP errors and JSON-RPC errors are unavailable; upstream text and key never surface", async () => {
    process.env.SOLACE_ALCHEMY_KEY = "secret-key-xyz";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stub([{ body: { jsonrpc: "2.0", id: 1, error: { code: -32600, message: "internal at https://x.example/secret-key-xyz" } } }]);
    const r = await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16);
    expect(r).toMatchObject({ ok: false, reason: "unavailable" });
    expect(JSON.stringify(r)).not.toContain("secret-key-xyz");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-key-xyz");
    stub([{ status: 503, body: {} }]);
    expect(await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(18)).toMatchObject({ ok: false, reason: "unavailable" });
  });
  it("budget exhaustion stops calls before any request is sent", async () => {
    process.env.SOLACE_ALCHEMY_DAILY_CU = "100"; // one transfers call costs 120
    const calls = stub([{ body: { jsonrpc: "2.0", id: 1, result: { transfers: [] } } }]);
    const r = await alchemyTransferHistory("mainnet", 1000)!.internalTransfersInBlock(16);
    expect(r).toMatchObject({ ok: false, reason: "budget-exhausted" });
    expect(calls).toHaveLength(0);
  });
  it("opens a circuit after repeated failures and stops calling the provider", async () => {
    const calls = stub([{ status: 503, body: {} }]);
    const src = alchemyTransferHistory("mainnet", 1000)!;
    for (let b = 1; b <= 3; b++) await src.internalTransfersInBlock(b);
    const r = await src.internalTransfersInBlock(4);
    expect(r).toMatchObject({ ok: false, reason: "circuit-open" });
    expect(calls).toHaveLength(3);
    expect(alchemyStatus("mainnet")).toMatchObject({ configured: true, circuitOpen: true });
  });
});
