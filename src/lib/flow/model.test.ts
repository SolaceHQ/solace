/** Flow model tests on transactions recorded verbatim from mainnet (reconstruct/__fixtures__). */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, reconstruct } from "@/lib/reconstruct/transaction";
import { buildFlow } from "./model";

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
