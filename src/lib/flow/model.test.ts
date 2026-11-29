/** Flow model tests on transactions recorded verbatim from mainnet (reconstruct/__fixtures__). */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, reconstruct } from "@/lib/reconstruct/transaction";
import { buildFlow, flowAmountText, provenanceText, type FlowRow } from "./model";

function load(name: string) {
  const f = JSON.parse(readFileSync(join(__dirname, "..", "reconstruct", "__fixtures__", `${name}.json`), "utf8"));
  return reconstruct({
    network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx: f.tx, receipt: f.receipt, blockTimestamp: f.blockTimestamp, head: f.head,
    analysis: analyze(f.tx, f.receipt), kinds: f.kinds, tokens: f.tokens, poolTokens: f.poolTokens, v4Pools: f.v4Pools, v4LookupFailed: false, rpcHost: "test", fetchedAt: f.recordedAt,
  });
}
const ALL = ["arbitrage", "v3swap", "v4swap", "reverted", "approval", "erc20", "native"];

describe("asset flow model: only reconstructed movements are drawn", () => {
  it.each(ALL)("%s: every row is a verified transfer or the derived fee, in execution order", (name) => {
    const r = load(name);
    const f = buildFlow(r);
    const ids = new Set(r.transfers.map((t) => t.id));
    for (const row of f.rows) {
      if (row.kind === "fee") {
        expect(row.provenance).toBe("derived");
        expect(row.amount).toBe(r.fee.feeWei);
      } else {
        expect(row.provenance).toBe("verified");
        expect(ids.has(row.transferId!)).toBe(true);
      }
    }
    expect(f.rows.filter((x) => x.kind !== "fee")).toHaveLength(r.transfers.length);
    const logs = f.rows.filter((x) => x.logIndex !== null).map((x) => x.logIndex!);
    expect(logs).toEqual([...logs].sort((a, b) => a - b));
    // No lane without a movement (no invented intermediaries).
    const used = new Set(f.rows.flatMap((x) => [x.from, x.to]));
    for (const l of f.lanes) expect(used.has(l.id) || f.swaps.some((s) => s.lane === l.id)).toBe(true);
  });

  it("per-lane net change matches the reconstruction's derived net changes", () => {
    for (const name of ["arbitrage", "v3swap", "erc20"]) {
      const r = load(name);
      const f = buildFlow(r);
      for (const c of r.netChanges.filter((x) => x.kind === "erc20")) {
        expect(f.lanes.find((l) => l.id === c.address)?.net[c.token!], `${name} ${c.address}`).toBe(c.delta);
      }
    }
  });

  it("two-hop V3 swap: both pools show matched input and output legs", () => {
    const f = buildFlow(load("v3swap"));
    expect(f.swaps).toHaveLength(2);
    for (const s of f.swaps) {
      expect(s.inRow).not.toBeNull();
      expect(s.outRow).not.toBeNull();
      expect(s.unshownLegs).toEqual([]);
    }
    expect(f.lanes.map((l) => l.role)).toEqual(["sender", "called", "pool", "pool", "fee"]);
  });

  it("native ETH swap leg settled internally is a note, never an invented edge", () => {
    const f = buildFlow(load("v4swap"));
    const s = f.swaps[0];
    expect(s.inRow).toBeNull();
    expect(s.unshownLegs).toEqual([expect.objectContaining({ side: "in", token: null, amount: "100000000000000000" })]);
    expect(f.rows.some((x) => x.from === s.lane && x.asset === "native")).toBe(false);
    expect(f.notes.join(" ")).toMatch(/not shown as a movement/);
  });

  it("mints come from a mint pseudo-lane; reverted transactions show only the fee", () => {
    const arb = buildFlow(load("arbitrage"));
    expect(arb.rows.find((x) => x.kind === "mint")?.from).toBe("mint");
    expect(arb.lanes[0].role).toBe("mint");
    const rev = buildFlow(load("reverted"));
    expect(rev.rows.map((x) => x.kind)).toEqual(["fee"]);
    expect(rev.notes.join(" ")).toMatch(/reverted/);
  });

  it("the fee can be excluded", () => {
    expect(buildFlow(load("native"), { includeFee: false }).rows.map((x) => x.kind)).toEqual(["native"]);
  });
});

describe("participants are named for what they are", () => {
  it("a plain ETH send to an account without code goes to a recipient, not a 'called contract'", () => {
    const r = load("native");
    expect(r.entities.find((e) => e.address === r.to)?.kind).toBe("eoa");
    expect(buildFlow(r).lanes.map((l) => l.role)).toEqual(["sender", "recipient", "fee"]);
  });

  it("a contract called by the transaction keeps the called-contract role", () => {
    expect(buildFlow(load("v3swap")).lanes.find((l) => l.id === load("v3swap").to)?.role).toBe("called");
  });

  it("a deployment's target is the created contract", () => {
    const f = JSON.parse(readFileSync(join(__dirname, "..", "reconstruct", "__fixtures__", "native.json"), "utf8"));
    const created = "0x00000000000000000000000000000000000c0de0";
    const tx = { ...f.tx, to: null };
    const receipt = { ...f.receipt, contractAddress: created };
    const r = reconstruct({
      network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx, receipt, blockTimestamp: f.blockTimestamp, head: f.head,
      analysis: analyze(tx, receipt), kinds: { ...f.kinds, [created]: "contract" }, tokens: {}, poolTokens: {}, v4Pools: {}, v4LookupFailed: false, rpcHost: "test", fetchedAt: "t",
    });
    expect(buildFlow(r).lanes.find((l) => l.id === created)?.role).toBe("created");
  });
});

describe("movement labels keep the amount that moved", () => {
  const T = "0x00000000000000000000000000000000000000aa";
  const tokens = { [T]: { address: T as `0x${string}`, name: "Game", symbol: "GAME", decimals: 0, source: "contract-call" as const } };
  const row = (over: Partial<FlowRow>) => ({ asset: T, assetKind: "erc20" as const, token: T as `0x${string}`, amount: "5", tokenId: null, ...over });
  it("an ERC-1155 movement shows its quantity, not just the id like an NFT", () => {
    expect(flowAmountText(row({ assetKind: "erc1155", tokenId: "7" }), tokens)).toBe("5 × #7 GAME");
  });
  it("an ERC-721 movement shows the token id", () => {
    expect(flowAmountText(row({ assetKind: "erc721", amount: "1", tokenId: "7" }), tokens)).toBe("#7 GAME");
  });
  it("fungible and native amounts are formatted with their decimals", () => {
    expect(flowAmountText(row({}), tokens)).toBe("5 GAME");
    expect(flowAmountText({ asset: "native", assetKind: "native", token: null, amount: "1500000000000000000", tokenId: null }, tokens)).toBe("1.5 ETH");
  });
  it("every row's rows carry the asset standard of the transfer they draw", () => {
    const r = load("arbitrage");
    const f = buildFlow(r);
    for (const x of f.rows) {
      const t = r.transfers.find((y) => y.id === x.transferId);
      expect(x.assetKind).toBe(t ? t.kind : "native");
    }
  });
});

describe("each movement states its evidence", () => {
  const base = { kind: "transfer" as const, provenance: "verified" as const, logIndex: 3, internal: null };
  it("in words a screen reader can announce", () => {
    expect(provenanceText(base)).toBe("verified by event log 3");
    expect(provenanceText({ ...base, kind: "native", logIndex: null })).toBe("verified top-level transaction value");
    expect(provenanceText({ ...base, kind: "fee", provenance: "derived" as never, logIndex: null })).toBe("derived from the receipt");
    expect(provenanceText({ ...base, kind: "internal", provenance: "indexed" as never, logIndex: null, internal: { source: "alchemy", traceAddress: "0", crossCheck: "not-checked" } })).toMatch(/not independently confirmed/);
    expect(provenanceText({ ...base, kind: "internal", logIndex: null, internal: { source: "alchemy", traceAddress: "0", crossCheck: "confirmed" } })).toMatch(/confirmed by archive balances/);
  });
});

describe("internal ETH movements (indexed provider)", () => {
  it("internal transfers become indexed rows after the logged rows, and a matched pool ETH leg becomes a swap row", () => {
    const f = JSON.parse(readFileSync(join(__dirname, "..", "reconstruct", "__fixtures__", "v4swap.json"), "utf8"));
    const analysis = analyze(f.tx, f.receipt, [
      { from: f.tx.to, to: "0x8876789976decbfcbbbe364623c63652db8c0904", amount: f.tx.value ? BigInt(f.tx.value).toString() : "1", traceAddress: "0", crossCheck: "not-checked" },
    ]);
    const r = reconstruct({
      network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx: f.tx, receipt: f.receipt, blockTimestamp: f.blockTimestamp, head: f.head,
      analysis, kinds: f.kinds, tokens: f.tokens, poolTokens: f.poolTokens, v4Pools: f.v4Pools, v4LookupFailed: false, rpcHost: "test", fetchedAt: f.recordedAt,
      sources: { internalTransfers: { status: "included", source: "alchemy", count: 1, confirmed: 0, inconclusive: 0 } },
    });
    const flow = buildFlow(r);
    const rows = flow.rows.filter((x) => x.internal);
    expect(rows).toHaveLength(1);
    expect(rows[0].provenance).toBe("indexed");
    const lastLogged = Math.max(...flow.rows.map((x, i) => (x.logIndex !== null ? i : -1)));
    expect(flow.rows.indexOf(rows[0])).toBeGreaterThan(lastLogged);
    expect(flow.notes.join(" ")).toMatch(/Alchemy/);
  });
});
