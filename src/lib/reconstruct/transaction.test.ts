import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeAbiParameters } from "viem";
import { analyze, reconstruct, routeShape } from "./transaction";
import { buildFlow } from "@/lib/flow/model";
import type { TokenMeta } from "./types";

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

// ---------- controlled fixtures for edge cases real data rarely shows ----------
const ADDR = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const word = (v: bigint) => encodeAbiParameters([{ type: "int256" }], [v]).slice(2);
const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const V3SWAP = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
const BATCH = "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb";
const DEPOSIT = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const SENDER = ADDR(0x5e);
const transferLog = (token: string, from: string, to: string, amount: bigint) => ({ address: token, topics: [TRANSFER, pad(from), pad(to)], data: `0x${word(amount)}` });
/** V3 Swap: amounts are the pool's deltas (positive = received by the pool). */
const v3SwapLog = (pool: string, a0: bigint, a1: bigint) => ({ address: pool, topics: [V3SWAP, pad(SENDER), pad(SENDER)], data: `0x${word(a0)}${word(a1)}${word(1n)}${word(1n)}${word(0n)}` });
const meta = (address: string, symbol: string | null, decimals: number | null = 18) => ({ address: address as `0x${string}`, name: symbol, symbol, decimals, source: "contract-call" as const });

function synth(o: { to?: string; value?: string; input?: string; logs?: { address: string; topics: string[]; data: string }[]; kinds?: Record<string, "eoa" | "contract" | "delegated" | "unknown">; tokens?: Record<string, TokenMeta>; poolTokens?: Record<string, { token0: `0x${string}`; token1: `0x${string}` }> }) {
  const tx = { hash: `0x${"ab".repeat(32)}`, from: SENDER, to: o.to ?? ADDR(0x70), nonce: "0x1", value: o.value ?? "0x0", input: o.input ?? "0x1234abcd", gas: "0x5208", type: "0x2", transactionIndex: "0x0" };
  const receipt = { status: "0x1", gasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, logs: (o.logs ?? []).map((l, i) => ({ ...l, logIndex: `0x${i.toString(16)}` })), blockNumber: "0x10", blockHash: `0x${"cd".repeat(32)}` };
  return reconstruct({
    network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx, receipt, blockTimestamp: 1, head: 20, analysis: analyze(tx, receipt),
    kinds: { [SENDER]: "eoa", ...(o.kinds ?? {}) }, tokens: o.tokens ?? {}, poolTokens: o.poolTokens ?? {}, v4Pools: {}, v4LookupFailed: false, rpcHost: "test", fetchedAt: "t",
  });
}

describe("route shape: multi-hop only when swaps actually chain", () => {
  const [A, B, C, D] = [ADDR(0xa1), ADDR(0xb1), ADDR(0xc1), ADDR(0xd1)];
  const [P1, P2] = [ADDR(0x01), ADDR(0x02)];
  const tokens = { [A]: meta(A, "AAA"), [B]: meta(B, "BBB"), [C]: meta(C, "CCC"), [D]: meta(D, "DDD") };

  it("routeShape classifies chain, split and separate from the legs alone", () => {
    const p = (i: string, o: string) => ({ tokenIn: { token: i as `0x${string}`, amount: "1", evidence: [] }, tokenOut: { token: o as `0x${string}`, amount: "1", evidence: [] } });
    expect(routeShape([p(A, B)])).toBe("chain");
    expect(routeShape([p(A, B), p(B, C)])).toBe("chain");
    expect(routeShape([p(A, B), p(A, B)])).toBe("split");
    expect(routeShape([p(A, B), p(C, D)])).toBe("separate");
  });

  it("a hop paying out native ETH chains into a WETH hop only with evidence of the wrap", () => {
    const W = ADDR(0xee);
    const hop = (i: string | null, o: string | null, ai = "1", ao = "1") => ({ tokenIn: { token: i as `0x${string}` | null, amount: ai, evidence: [] }, tokenOut: { token: o as `0x${string}` | null, amount: ao, evidence: [] } });
    const official = () => "official" as const;
    const labelled = () => "labelled" as const;
    // official WETH: chain regardless of amount (fees may differ)
    expect(routeShape([hop(A, null, "1", "10"), hop(W, B, "9", "1")], official)).toBe("chain");
    // a WETH-labelled token: chain only when the amounts match exactly
    expect(routeShape([hop(A, null, "1", "10"), hop(W, B, "10", "1")], labelled)).toBe("chain");
    expect(routeShape([hop(A, null, "1", "10"), hop(W, B, "9", "1")], labelled)).toBe("separate");
    // anything else is not a wrap link
    expect(routeShape([hop(A, null, "1", "10"), hop(W, B, "10", "1")])).toBe("separate");
  });

  it("one trade split across two pools is a swap, not a multi-hop route", () => {
    const r = synth({
      tokens,
      poolTokens: { [P1]: { token0: A, token1: B }, [P2]: { token0: A, token1: B } },
      logs: [transferLog(B, P1, SENDER, 90n), transferLog(A, SENDER, P1, 100n), v3SwapLog(P1, 100n, -90n), transferLog(B, P2, SENDER, 45n), transferLog(A, SENDER, P2, 50n), v3SwapLog(P2, 50n, -45n)],
    });
    const i = r.interpretations[0];
    expect(i.type).toBe("swap");
    expect(i.summary).toBe("Sender swapped 0.00000000000000015 AAA for 0.000000000000000135 BBB (split across 2 pools)");
    expect(i.rationale).not.toMatch(/BBB → BBB/);
  });

  it("two unrelated swaps are reported as separate swaps, not one route", () => {
    const r = synth({
      tokens,
      poolTokens: { [P1]: { token0: A, token1: B }, [P2]: { token0: C, token1: D } },
      logs: [transferLog(B, P1, SENDER, 90n), transferLog(A, SENDER, P1, 100n), v3SwapLog(P1, 100n, -90n), transferLog(D, P2, SENDER, 45n), transferLog(C, SENDER, P2, 50n), v3SwapLog(P2, 50n, -45n)],
    });
    const i = r.interpretations[0];
    expect(i.type).toBe("swap");
    expect(i.summary).toMatch(/^2 separate swaps: .*AAA → .*BBB; .*CCC → .*DDD$/);
    expect(r.interpretations.some((x) => x.type === "multi-hop-swap")).toBe(false);
  });
});

describe("WETH9-signature events are a wrap only for a token contract", () => {
  const WRAPPER = ADDR(0x99);
  const deposit = { address: WRAPPER, topics: [DEPOSIT, pad(SENDER)], data: `0x${word(10n ** 15n)}` };

  it("from a delegated wallet (as seen on mainnet), no wrap is claimed and the step says why", () => {
    const r = synth({ logs: [deposit], kinds: { [WRAPPER]: "delegated" }, tokens: { [WRAPPER]: meta(WRAPPER, null, null) } });
    expect(r.interpretations.some((i) => i.type === "wrap")).toBe(false);
    const step = r.steps.find((s) => s.logIndex === 0);
    expect(step?.title).toBe("Deposit event (WETH9 signature)");
    expect(step?.detail).toMatch(/EIP-7702 delegated wallet that is not a recognised token contract/);
  });

  it("from the official WETH, the wrap is high confidence", () => {
    const r = synth({ logs: [deposit], kinds: { [WRAPPER]: "contract" }, tokens: { [WRAPPER]: { ...meta(WRAPPER, "WETH"), identity: { status: "official" } as never } } });
    expect(r.interpretations.find((i) => i.type === "wrap")).toMatchObject({ summary: "Wrapped 0.001 ETH into WETH", confidence: "high" });
  });

  it("from another token contract, the wrap stays medium and says it is not the official WETH", () => {
    const r = synth({ logs: [deposit], kinds: { [WRAPPER]: "contract" }, tokens: { [WRAPPER]: meta(WRAPPER, "XWETH") } });
    const w = r.interpretations.find((i) => i.type === "wrap");
    expect(w?.confidence).toBe("medium");
    expect(w?.rationale).toMatch(/not the official wrapped ETH/);
  });
});

describe("plain ETH sends are recognised whatever the recipient is", () => {
  const TO = ADDR(0x42);
  it("to an EIP-7702 delegated wallet: a native transfer, not an unexplained contract call", () => {
    const r = synth({ to: TO, value: "0xde0b6b3a7640000", input: "0x", kinds: { [TO]: "delegated" } });
    expect(r.interpretations[0]).toMatchObject({ type: "native-transfer", confidence: "high", summary: "Sent 1 ETH to 0x0000…0042 (EIP-7702 delegated wallet)" });
  });
  it("to a contract with nothing else recognised: a medium native transfer that says onward movement is not observable", () => {
    const r = synth({ to: TO, value: "0xde0b6b3a7640000", input: "0x", kinds: { [TO]: "contract" } });
    expect(r.interpretations[0]).toMatchObject({ type: "native-transfer", confidence: "medium" });
    expect(r.interpretations[0].rationale).toMatch(/not observable/);
    expect(r.interpretations.some((i) => i.type === "contract-call")).toBe(false);
  });
});

describe("ERC-1155 batch transfers", () => {
  const T = ADDR(0x11);
  const batch = (ids: bigint[], values: bigint[]) => ({
    address: T,
    topics: [BATCH, pad(SENDER), pad(SENDER), pad(ADDR(0x22))],
    data: encodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }], [ids, values]),
  });
  it("pairs each token id with its amount", () => {
    const r = synth({ logs: [batch([1n, 2n], [5n, 7n])] });
    expect(r.transfers.map((t) => [t.tokenId, t.amount])).toEqual([["1", "5"], ["2", "7"]]);
  });
  it("mismatched ids and amounts: nothing is invented, and the report says so", () => {
    const r = synth({ logs: [batch([1n, 2n, 3n], [5n])] });
    expect(r.transfers).toHaveLength(0);
    expect(r.limitations.join(" ")).toMatch(/different number of token ids and amounts \(log 0\)/);
  });
});

describe("asset-flow notes describe the data source actually used", () => {
  it("an unmatched native ETH leg says Alchemy had no match when internal transfers were included", () => {
    const r = load("v4swap");
    const nativeLeg = (x: ReturnType<typeof buildFlow>) => x.swaps.flatMap((s) => s.unshownLegs).find((l) => l.token === null);
    expect(nativeLeg(buildFlow(r))?.reason).toMatch(/not observable on this RPC/);
    const withAlchemy = { ...r, sources: { internalTransfers: { status: "included", source: "alchemy" } } } as unknown as typeof r;
    expect(nativeLeg(buildFlow(withAlchemy))?.reason).toMatch(/no internal ETH transfer reported by Alchemy matches/);
  });
});
