/**
 * Service tests: full fetch -> analyze -> enrich -> reconstruct pipelines replayed
 * from JSON-RPC cassettes recorded against Robinhood Chain mainnet.
 * Re-record with: SOLACE_RECORD=1 npx vitest run src/lib/services
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { useCassette, type CassetteSession } from "../../../test-support/vitestRpc";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { reconstructTransaction } from "./transaction";
import { walletReport } from "./wallet";
import { blockReport } from "./block";
import { networkStatus } from "./network";

const dir = join(__dirname, "__cassettes__");
let session: CassetteSession | null = null;

beforeEach(() => {
  cache.clear();
  resetUpstreamBudget();
});
afterEach(() => {
  session?.save();
  expect(session?.misses ?? []).toEqual([]);
  session = null;
  vi.unstubAllGlobals();
});

const TX = {
  arbitrage: "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158",
  v4swap: "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69",
  stock: "0x4a33542b9e45ca363af50f3daf3f03c14f80a5f249a6e00ec407800077a2ca00",
  busy: "0x1fe9abbd12347a8e93115c3d8c356bbb424ad254186f783191d6ff19c6260d26",
} as const;

describe("transaction service (recorded mainnet)", () => {
  it("V4 pool lookup scans newest windows first and stops early (C2)", async () => {
    session = useCassette(join(dir, "tx-v4swap.json"), "V4 native ETH swap");
    const r = await reconstructTransaction("mainnet", TX.v4swap);
    const logScans = session.calls.filter((c) => c.method === "eth_getLogs").length;
    expect(logScans).toBeGreaterThan(0);
    expect(logScans).toBeLessThanOrEqual(3); // previously 13 parallel window scans
    expect(r.pools[0].tokenIn?.token).toBeNull();
    // H1: native ETH leg is never "high"
    expect(r.pools[0].confidence).toBe("medium");
    expect(r.interpretations[0].confidence).toBe("medium");
    expect(r.interpretations[0].rationale).toMatch(/not observable/);
  });

  it("repeated lookups are served from cache, including negative V4 results", async () => {
    session = useCassette(join(dir, "tx-arbitrage.json"), "Executor-contract route across V4 and V3");
    await reconstructTransaction("mainnet", TX.arbitrage);
    const first = session.calls.length;
    await reconstructTransaction("mainnet", TX.arbitrage);
    expect(session.calls.length).toBe(first);
  });

  it("stock token transfers carry the ERC-8056 scaled UI amount and are not double counted", async () => {
    session = useCassette(join(dir, "tx-stock.json"), "NVDA stock token swap with TransferWithScaledUI");
    const r = await reconstructTransaction("mainnet", TX.stock);
    const scaled = r.transfers.filter((t) => t.scaled);
    expect(scaled.length).toBeGreaterThan(0);
    const t = scaled[0];
    expect(r.tokens[t.token!]?.symbol).toBe("NVDA");
    expect(BigInt(t.scaled!.amount)).toBeGreaterThan(BigInt(t.amount)); // multiplier > 1 at recording
    // The scaled event does not create a second transfer or a separate timeline step.
    expect(r.transfers.filter((x) => x.logIndex === t.scaled!.logIndex)).toHaveLength(0);
    expect(r.steps.some((s) => s.logIndex === t.scaled!.logIndex)).toBe(false);
    expect(r.limitations.join(" ")).toMatch(/ERC-8056/);
  });

  it("busy 410-log transaction produces grouped, ranked interpretations (H3)", async () => {
    session = useCassette(join(dir, "tx-busy.json"), "410-log transaction with 128 V4 liquidity events");
    const r = await reconstructTransaction("mainnet", TX.busy);
    expect(r.logs.length).toBe(410);
    expect(r.interpretations.length).toBeLessThanOrEqual(10); // was 129
    const liq = r.interpretations.filter((i) => i.type.startsWith("liquidity"));
    expect(liq.some((i) => /\(\d+ events\)/.test(i.summary))).toBe(true);
    expect(r.interpretations[0].type).toMatch(/swap/); // ranked first
    // Entity and token fan-out is bounded (C2).
    expect(session.calls.length).toBeLessThanOrEqual(200);
  });
});

describe("wallet service (recorded mainnet)", () => {
  it("aggregates cover every transfer in range, not only the displayed list (H2)", async () => {
    session = useCassette(join(dir, "wallet-executor.json"), "Busy executor contract, 1 window");
    const w = await walletReport("mainnet", "0xbce4db078e159fb0a75bd5c69421e17486aa68bb", { windows: 1, before: null });
    expect(w.totals.transfers).toBeGreaterThan(0);
    const counted = w.counterparties.reduce((a, c) => a + c.inCount + c.outCount, 0);
    const nonSelf = w.totals.transfers - w.transfers.filter((t) => t.direction === "self").length;
    expect(counted).toBe(nonSelf);
    expect(w.tokenFlows.reduce((a, f) => a + f.transfers, 0)).toBe(w.totals.transfers);
    expect(w.kind).toBe("contract");
    // Scan stays behind the pinned head (load-balanced nodes can lag).
    expect(w.scan.toBlock).toBeLessThan(w.head);
  });
});

describe("block and network services (recorded mainnet)", () => {
  it("block report includes receipts status", async () => {
    session = useCassette(join(dir, "block.json"), "Block 124906898");
    const b = await blockReport("mainnet", 124906898);
    expect(b.transactions.length).toBeGreaterThan(0);
    expect(b.receiptsAvailable).toBe(true);
    expect(b.transactions.every((t) => t.status !== "unknown")).toBe(true);
  });

  it("network status verifies chain id", async () => {
    session = useCassette(join(dir, "network.json"), "Network status at pinned head");
    const s = await networkStatus("mainnet");
    expect(s.chainIdVerified).toBe(true);
    expect(s.recentBlocks.length).toBe(24);
  });
});
