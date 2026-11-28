/**
 * Unit regressions for reconstruction logic. Inputs here are constructed to isolate
 * one rule each (they are test vectors, not claims about chain data).
 */
import { describe, expect, it } from "vitest";
import { buildPools, rankInterpretations, v2Legs, v3Legs, v4Legs } from "./transaction";
import { groupSteps } from "./steps";
import type { AssetTransfer, DecodedLog, ExecutionStep, Hex, Interpretation } from "./types";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const T0 = A(0xa0), T1 = A(0xa1), POOL = A(0xb0), PM = A(0xc0), USER = A(0xd0);
const ZERO = A(0);

describe("M11: V2 swap direction", () => {
  it("resolves the simple one-in, one-out shapes", () => {
    expect(v2Legs({ amount0In: "10", amount1In: "0", amount0Out: "0", amount1Out: "7" }, T0, T1)).toEqual({ in: { token: T0, amount: "10" }, out: { token: T1, amount: "7" } });
    expect(v2Legs({ amount0In: "0", amount1In: "5", amount0Out: "3", amount1Out: "0" }, T0, T1)).toEqual({ in: { token: T1, amount: "5" }, out: { token: T0, amount: "3" } });
  });
  it("refuses to guess on flash swaps and dual-sided amounts", () => {
    expect(v2Legs({ amount0In: "10", amount1In: "0", amount0Out: "4", amount1Out: "7" }, T0, T1)).toBeNull(); // previously reported 6 in
    expect(v2Legs({ amount0In: "10", amount1In: "2", amount0Out: "0", amount1Out: "7" }, T0, T1)).toBeNull();
    expect(v2Legs({ amount0In: "0", amount1In: "0", amount0Out: "0", amount1Out: "7" }, T0, T1)).toBeNull();
  });
});

describe("V3 and V4 sign conventions", () => {
  it("V3: positive is received by the pool", () => {
    expect(v3Legs({ amount0: "100", amount1: "-90" }, T0, T1)?.in).toEqual({ token: T0, amount: "100" });
    expect(v3Legs({ amount0: "-100", amount1: "90" }, T0, T1)?.out).toEqual({ token: T0, amount: "100" });
    expect(v3Legs({ amount0: "0", amount1: "-90" }, T0, T1)).toBeNull();
  });
  it("V4: negative is paid by the swapper; zero address is native ETH", () => {
    expect(v4Legs({ amount0: "-100", amount1: "90" }, ZERO, T1)).toEqual({ in: { token: null, amount: "100" }, out: { token: T1, amount: "90" } });
    expect(v4Legs({ amount0: "5", amount1: "-6" }, T0, T1)?.in).toEqual({ token: T1, amount: "6" });
  });
});

function log(index: number, key: string, address: Hex, args: Record<string, string>, topic1: Hex = A(0)): DecodedLog {
  return {
    index,
    address,
    topics: [A(1), topic1],
    data: "0x",
    event: { key, label: key, name: key, family: "x" },
    args: Object.entries(args).map(([name, value]) => ({ name, type: "uint256", value })),
    identified: null,
  };
}
function tr(i: number, token: Hex, from: Hex, to: Hex, amount: string): AssetTransfer {
  return { id: `t:${i}`, kind: "erc20", token, from, to, amount, tokenId: null, logIndex: i, flag: null, scaled: null, provenance: "verified", internal: null };
}

describe("M12: V4 correlation window is bounded by the next swap on the same pool", () => {
  const ID = A(0x1d);
  const v4Pools = { [ID]: { currency0: T0, currency1: T1, fee: 0, hooks: ZERO, initBlock: 1, initTx: A(9) } };
  it("does not attach a transfer that belongs to a later swap on the same pool", () => {
    const logs = [
      log(1, "v4.swap", PM, { amount0: "-100", amount1: "90" }, ID),
      log(3, "v4.swap", PM, { amount0: "-100", amount1: "90" }, ID),
    ];
    // Only one settlement transfer of T0 into the PM, after the second swap.
    const transfers = [tr(4, T0, USER, PM, "100"), tr(5, T1, PM, USER, "90")];
    const pools = buildPools({ poolTokens: {}, v4Pools, v4LookupFailed: false }, logs, transfers);
    const firstEvidence = pools[0].tokenIn!.evidence.map((e) => e.ref);
    expect(firstEvidence).not.toContain("log:4"); // previously matched (unbounded window)
    expect(pools[0].confidence).toBe("medium");
    expect(pools[1].tokenIn!.evidence.map((e) => e.ref)).toContain("log:4");
    expect(pools[1].confidence).toBe("high");
  });
});

describe("H1: native ETH legs never reach high confidence", () => {
  it("caps a V4 swap with a native leg at medium even when the token leg matches", () => {
    const ID = A(0x2d);
    const v4Pools = { [ID]: { currency0: ZERO, currency1: T1, fee: 0, hooks: ZERO, initBlock: 1, initTx: A(9) } };
    const pools = buildPools({ poolTokens: {}, v4Pools, v4LookupFailed: false }, [log(1, "v4.swap", PM, { amount0: "-100", amount1: "90" }, ID)], [tr(2, T1, PM, USER, "90")]);
    expect(pools[0].confidence).toBe("medium");
    expect(pools[0].rationale).toMatch(/natively/);
  });
  it("token-only V3 swap with both legs matched is high", () => {
    const pools = buildPools(
      { poolTokens: { [POOL]: { token0: T0, token1: T1 } }, v4Pools: {}, v4LookupFailed: false },
      [log(3, "v3.swap", POOL, { amount0: "100", amount1: "-90" })],
      [tr(1, T1, POOL, USER, "90"), tr(2, T0, USER, POOL, "100")],
    );
    expect(pools[0].confidence).toBe("high");
  });
});

describe("H3: ranking and step grouping", () => {
  it("ranks swaps above liquidity and approvals", () => {
    const mk = (type: Interpretation["type"]): Interpretation => ({ id: "x", type, summary: type, confidence: "high", rationale: "r", evidence: [] });
    const ranked = rankInterpretations([mk("approval"), mk("liquidity-add"), mk("swap")]);
    expect(ranked.map((r) => r.type)).toEqual(["swap", "liquidity-add", "approval"]);
    expect(ranked.map((r) => r.id)).toEqual(["i:0", "i:1", "i:2"]);
  });
  it("groups runs of 3+ identical steps and preserves every step", () => {
    const st = (seq: number, title: string): ExecutionStep => ({ seq, kind: "event", title, detail: "", address: POOL, logIndex: seq, provenance: "verified", transferIds: [] });
    const steps = [st(0, "A"), st(1, "B"), st(2, "B"), st(3, "B"), st(4, "B"), st(5, "C"), st(6, "C")];
    const g = groupSteps(steps);
    expect(g.map((x) => x.steps.length)).toEqual([1, 4, 1, 1]);
    expect(g.flatMap((x) => x.steps).length).toBe(steps.length);
  });
  it("groups interleaved repeating patterns (real 410-log tx shape: Liquidity, X, X, Liquidity, X, X …)", () => {
    const st = (seq: number, title: string, address: Hex): ExecutionStep => ({ seq, kind: "event", title, detail: "", address, logIndex: seq, provenance: "verified", transferIds: [] });
    const steps: ExecutionStep[] = [{ ...st(0, "Call", USER), kind: "call" }];
    for (let k = 0; k < 10; k++) steps.push(st(steps.length, "Liquidity modified", PM), st(steps.length + 1, "Unknown", POOL), st(steps.length + 2, "Unknown", POOL));
    steps.push({ ...st(steps.length, "Done", USER), kind: "outcome" });
    const g = groupSteps(steps);
    expect(g.map((x) => [x.period, x.repeats])).toEqual([[1, 1], [3, 10], [1, 1]]);
    expect(g.flatMap((x) => x.steps).map((x) => x.seq)).toEqual(steps.map((x) => x.seq));
  });
});
