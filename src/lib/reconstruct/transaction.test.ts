import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, reconstruct } from "./transaction";

/** Fixtures are recorded verbatim from Robinhood Chain mainnet (scripts/record-fixtures.ts). */
function load(name: string) {
  const f = JSON.parse(readFileSync(join(__dirname, "__fixtures__", `${name}.json`), "utf8"));
  return reconstruct({
    network: "mainnet",
    chainId: 4663,
    nativeSymbol: "ETH",
    tx: f.tx,
    receipt: f.receipt,
    blockTimestamp: f.blockTimestamp,
    head: f.head,
    analysis: analyze(f.tx, f.receipt),
    kinds: f.kinds,
    tokens: f.tokens,
    poolTokens: f.poolTokens,
    v4Pools: f.v4Pools,
    v4LookupFailed: false,
    rpcHost: "test",
    fetchedAt: f.recordedAt,
  });
}

describe("transaction reconstruction (real mainnet fixtures)", () => {
  it("plain native transfer", () => {
    const r = load("native");
    expect(r.status).toBe("success");
    expect(r.transfers).toHaveLength(1);
    expect(r.transfers[0].kind).toBe("native");
    expect(r.interpretations[0].type).toBe("native-transfer");
    expect(r.interpretations[0].confidence).toBe("high");
    const sum = r.netChanges.reduce((a, c) => a + BigInt(c.delta), 0n);
    expect(sum).toBe(0n);
  });

  it("ERC-20 transfer decodes call and event consistently", () => {
    const r = load("erc20");
    expect(r.call.match?.name).toBe("transfer");
    expect(r.call.provenance).toBe("inferred");
    expect(r.transfers).toHaveLength(1);
    expect(r.transfers[0].amount).toBe(r.call.args.find((a) => a.name === "amount")?.value);
    expect(r.interpretations.map((i) => i.type)).toEqual(["token-transfer"]);
  });

  it("unlimited approval is flagged", () => {
    const r = load("approval");
    const i = r.interpretations.find((x) => x.type === "approval");
    expect(i?.summary).toMatch(/unlimited/);
    expect(i?.evidence[0].ref).toBe("log:0");
  });

  it("reverted transaction has no flows and a single failure interpretation", () => {
    const r = load("reverted");
    expect(r.status).toBe("reverted");
    expect(r.transfers).toHaveLength(0);
    expect(r.interpretations).toHaveLength(1);
    expect(r.interpretations[0].type).toBe("failed-execution");
    expect(BigInt(r.fee.feeWei)).toBeGreaterThan(0n);
  });

  it("V3 multi-hop swap resolves both legs with transfer evidence", () => {
    const r = load("v3swap");
    expect(r.pools).toHaveLength(2);
    for (const p of r.pools) {
      expect(p.confidence).toBe("high");
      expect(p.tokenIn?.evidence.some((e) => e.kind === "transfer")).toBe(true);
    }
    // hop output feeds next hop input
    expect(r.pools[0].tokenOut?.token).toBe(r.pools[1].tokenIn?.token);
    expect(r.pools[0].tokenOut?.amount).toBe(r.pools[1].tokenIn?.amount);
    const swap = r.interpretations.find((i) => i.type === "multi-hop-swap");
    expect(swap?.summary).toMatch(/^Sender swapped/);
    expect(swap?.confidence).toBe("high");
  });

  it("V4 swap uses Initialize-resolved currencies and native ETH leg", () => {
    const r = load("v4swap");
    expect(r.pools).toHaveLength(1);
    const p = r.pools[0];
    expect(p.protocol).toBe("uniswap-v4");
    expect(p.tokenIn?.token).toBeNull(); // native ETH
    expect(p.tokenIn?.amount).toBe(r.value);
    expect(r.interpretations[0].type).toBe("swap");
  });

  it("executor-contract arbitrage attributes to the called contract with reduced confidence", () => {
    const r = load("arbitrage");
    expect(r.pools.map((p) => p.protocol)).toEqual(["uniswap-v4", "uniswap-v3"]);
    const i = r.interpretations[0];
    expect(i.summary).toMatch(/^Called contract/);
    expect(i.confidence).toBe("medium");
    // steps preserve log order
    const idx = r.steps.filter((s) => s.logIndex !== null).map((s) => s.logIndex!);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
  });

  it("every interpretation carries a rationale and inferred steps carry confidence", () => {
    for (const n of ["native", "erc20", "approval", "reverted", "v3swap", "v4swap", "arbitrage"]) {
      const r = load(n);
      for (const i of r.interpretations) expect(i.rationale.length).toBeGreaterThan(10);
      for (const s of r.steps) if (s.provenance === "inferred") expect(s.confidence).toBeDefined();
      expect(r.limitations.length).toBeGreaterThanOrEqual(3);
    }
  });
});
