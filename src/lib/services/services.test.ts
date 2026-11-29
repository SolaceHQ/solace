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
import { resolveOfficial, tokenReport } from "./token";
import { finalityFor } from "./finality";
import { relatedTransactions } from "./related";
import { getHead } from "@/lib/chain/reads";
import { resetRegistry } from "@/lib/tokens/registry";

const dir = join(__dirname, "__cassettes__");
let session: CassetteSession | null = null;

beforeEach(() => {
  cache.clear();
  resetUpstreamBudget();
  resetRegistry();
});
afterEach(() => {
  const misses = session?.misses ?? [];
  session?.save();
  session = null;
  // Restore fetch before asserting so a failure cannot leak the stub into the next test.
  vi.unstubAllGlobals();
  expect(misses).toEqual([]);
});

const TX = {
  arbitrage: "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158",
  v4swap: "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69",
  stock: "0x4a33542b9e45ca363af50f3daf3f03c14f80a5f249a6e00ec407800077a2ca00",
  busy: "0x1fe9abbd12347a8e93115c3d8c356bbb424ad254186f783191d6ff19c6260d26",
  impostorUsdg: "0xed69049a5c432449b0ce5318c002256204bc029812af795a9aca3fd534a3ccc2",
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
    // Verified token identity: registry address + on-chain uid() + symbol all agree.
    const nvda = r.tokens[t.token!]?.identity;
    expect(nvda?.status).toBe("official");
    expect(nvda?.checks.every((c) => c.ok === true)).toBe(true);
    expect(r.tokenRegistry?.source).toBe("live");
    expect(r.interpretations.some((i) => i.type === "token-warning")).toBe(false);
  });

  it("a transaction moving an impostor USDG raises a token warning that names the official contract", async () => {
    session = useCassette(join(dir, "tx-impostor-usdg.json"), "Transfer of a non-official token using the USDG symbol");
    const r = await reconstructTransaction("mainnet", TX.impostorUsdg);
    const impostor = "0x971ee6440297240871504a3b3a625c711e47b5fa";
    expect(r.tokens[impostor]?.identity?.status).toBe("impersonation-risk");
    const w = r.interpretations.find((i) => i.type === "token-warning");
    expect(w?.summary).toMatch(/imitates official USDG/);
    expect(w?.rationale).toContain("0x5fc5360d0400a0fd4f2af552add042d716f1d168");
    expect(r.interpretations[0].type).toBe("token-warning"); // ranked first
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
    const w = await walletReport("mainnet", "0xbce4db078e159fb0a75bd5c69421e17486aa68bb", { windows: 1, before: 124_905_000 }); // fixed historical window (executor active around block 124,901,239)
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

describe("token service (recorded mainnet)", () => {
  it("official stock token report passes every identity check", async () => {
    session = useCassette(join(dir, "token-nvda.json"), "Official NVDA stock token");
    const t = await tokenReport("mainnet", "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec");
    expect(t.meta?.symbol).toBe("NVDA");
    expect(t.meta?.identity?.status).toBe("official");
    expect(t.meta?.identity?.checks.map((c) => [c.id, c.ok])).toEqual([
      ["address-in-official-list", true],
      ["onchain-uid", true],
      ["onchain-symbol", true],
      ["registry-status", true],
    ]);
  });
  it("impostor token report is high risk; no uid() call is made for non-official tokens", async () => {
    session = useCassette(join(dir, "token-impostor.json"), "Impostor USDG token");
    const t = await tokenReport("mainnet", "0x971ee6440297240871504a3b3a625c711e47b5fa");
    expect(t.meta?.identity?.risk?.level).toBe("high");
    // name, symbol and decimals in one Multicall3 call; a uid() read would be a second, separate call.
    expect(session.calls.filter((c) => c.method === "eth_call").length).toBe(1);
  });
  it("symbol search resolves only official tokens", async () => {
    session = useCassette(join(dir, "token-resolve.json"), "No RPC needed");
    const r = await resolveOfficial("mainnet", "nvda");
    expect(r.matches.map((m) => m.address)).toEqual(["0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec"]);
    expect((await resolveOfficial("mainnet", "USDG")).matches[0].kind).toBe("core");
    expect((await resolveOfficial("mainnet", "notarealtoken")).matches).toEqual([]);
    expect(session.calls.length).toBe(0);
  });
});

describe("finality service (recorded mainnet)", () => {
  it("classifies an old block as finalized, the safe-tag block as posted, and the head consistently", async () => {
    session = useCassette(join(dir, "finality.json"), "Finality of old, safe-tag and head blocks");
    const old = await finalityFor("mainnet", 124_901_239);
    expect(old.stage).toBe("finalized");
    expect(old.evidence.tags.finalized).toBeGreaterThanOrEqual(124_901_239);
    expect(old.evidence.batch.status).toBe("ok");

    const safeBlock = old.evidence.tags.safe!;
    const atSafe = await finalityFor("mainnet", safeBlock);
    expect(atSafe.stage === "posted" || atSafe.stage === "finalized").toBe(true);
    expect(atSafe.l1Safe).toBe(true);
    expect(atSafe.evidence.batch.status).toBe("ok");
    expect(Number(atSafe.evidence.batch.l1Confirmations)).toBeGreaterThan(0);

    const tip = await getHead("mainnet"); // pinned head, ~100 blocks (~12 s) behind the live tip at recording
    const head = await finalityFor("mainnet", tip);
    expect(tip).toBeGreaterThan(old.evidence.tags.safe!);
    // Above the safe and finalized tags: never finalized; soft only when NodeInterface reports no batch.
    expect(head.stage).not.toBe("finalized");
    if (head.stage === "soft") expect(head.evidence.batch.status).toBe("no-batch");
    if (head.stage === "posted") expect(head.evidence.batch.status).toBe("ok");
  });
  it("finalized results are cached; earlier stages are re-checked", async () => {
    session = useCassette(join(dir, "finality-cache.json"), "Finality cache behaviour");
    await finalityFor("mainnet", 124_901_239);
    const n = session.calls.length;
    await finalityFor("mainnet", 124_901_239);
    expect(session.calls.length).toBe(n);
  });
});

describe("related transactions (recorded mainnet)", () => {
  it("links a router swap to the approval that enabled it and to earlier activity in the same pool", async () => {
    session = useCassette(join(dir, "related-v3swap.json"), "Related: V3 two-hop swap");
    const r = await relatedTransactions("mainnet", "0x6780a6f519cba9f789b3d444c6feeb0780bfdd9edc1a44a2eddf3b7b783a3266");
    const a = r.relationships.find((x) => x.type === "approval-enabled");
    expect(a?.tx.startsWith("0x0d8ab553e0")).toBe(true); // latest approval to the router before this spend
    expect(a?.confidence).toBe("high");
    expect(a?.provenance).toBe("inferred");
    expect(r.relationships.some((x) => x.type === "pool-state-before" && x.provenance === "derived")).toBe(true);
    expect(r.relationships.every((x) => x.evidence.length > 0 && x.rationale.length > 20)).toBe(true);
    expect(session.calls.length).toBeLessThanOrEqual(260);
  });
  it("links an approval to the later transaction that used it", async () => {
    session = useCassette(join(dir, "related-approval.json"), "Related: approval then use");
    const r = await relatedTransactions("mainnet", "0xbf41ed0ff12ecb9e5dca882f337cf1e113ba7e6ebf72bdc72a8fab712f278b48");
    const u = r.relationships.find((x) => x.type === "approval-used");
    expect(u?.tx.startsWith("0x6ef0047433")).toBe(true);
    expect(u?.direction).toBe("after");
  });
  it("links transactions acting on the same V3 liquidity position as verified", async () => {
    session = useCassette(join(dir, "related-lp.json"), "Related: LP position #365485");
    const r = await relatedTransactions("mainnet", "0xb6ff596ccd47858fb45eb85f91a7aa8cf1de581cc4e13dfcc71a25524821d66d");
    const lp = r.relationships.filter((x) => x.type === "lp-position");
    expect(lp.length).toBeGreaterThan(0);
    expect(lp.every((x) => x.provenance === "verified")).toBe(true);
    expect(lp.some((x) => x.summary.includes("#365485"))).toBe(true);
  });
  it("links a later swap in the same pool and block as a state dependency", async () => {
    session = useCassette(join(dir, "related-arbitrage.json"), "Related: executor route");
    const r = await relatedTransactions("mainnet", "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158");
    const after = r.relationships.find((x) => x.type === "pool-state-after");
    expect(after?.at.block).toBe(124_901_239);
    expect(r.limitations.join(" ")).toMatch(/nonce/);
  });
});

describe("reconstruction accuracy regressions (recorded mainnet)", () => {
  it("a trade split across two WETH/USDG pools is one swap, not a multi-hop route", async () => {
    session = useCassette(join(dir, "tx-split-route.json"), "WETH to USDG split across two pools (mainnet)");
    const r = await reconstructTransaction("mainnet", "0x616469fc88b919d83d4a367cc85121d90563889c603a7537254f4cb2f598aa63");
    expect(r.pools).toHaveLength(2);
    expect(r.pools.every((p) => p.confidence === "high")).toBe(true);
    const i = r.interpretations[0];
    expect(i.type).toBe("swap");
    expect(i.summary).toMatch(/swapped 0\.643329 WETH for 1,068\.582125 USDG \(split across 2 pools\)$/);
    expect(i.rationale).toContain("route WETH → USDG split across 2 pools");
    expect(i.rationale).not.toContain("USDG → USDG");
  });

  it("a Deposit event from an EIP-7702 wallet is not reported as wrapping ETH", async () => {
    session = useCassette(join(dir, "tx-deposit-event-wallet.json"), "Deposit(address,uint256) emitted by an EIP-7702 wallet, not WETH (mainnet)");
    const r = await reconstructTransaction("mainnet", "0x2c1cd865178064457e4c3d5c60cf7962fc48a0459ec1f2b7d482517ff3429f7a");
    expect(r.entities.find((e) => e.address === "0x1111110f0f73c0b2ef09ec012eae758b3e03a902")?.kind).toBe("delegated");
    expect(r.interpretations.some((i) => i.type === "wrap")).toBe(false);
    const step = r.steps.find((s) => s.logIndex === 14);
    expect(step?.title).toBe("Deposit event (WETH9 signature)");
    expect(step?.detail).toMatch(/not interpreted as wrapping/);
    // The swap itself is still reconstructed.
    expect(r.interpretations[0].type).toBe("swap");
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
