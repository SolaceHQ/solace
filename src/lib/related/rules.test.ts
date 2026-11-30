/** Rule-level tests. Inputs are constructed to isolate one rule each (test vectors, not chain claims). */
import { describe, expect, it } from "vitest";
import {
  allowanceSpends,
  approvalEnabled,
  approvalUsed,
  withAllowanceCheck,
  assetLink,
  operativeApproval,
  poolStateRelationships,
  positionRelationships,
  swapDirection,
  type ApprovalLog,
  type PoolTouch,
} from "./rules";
import type { Hex } from "@/lib/reconstruct/types";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const TOKEN = A(0x70), OWNER = A(0x0a), ROUTER = A(0xb0), OTHER = A(0xc0), POOL = A(0xd0);
const MAX = (2n ** 256n - 1n).toString();

describe("allowance spends", () => {
  const kinds = { [OWNER]: "eoa", [ROUTER]: "contract", [A(0x0d)]: "delegated" };
  it("tokens leaving an EOA in a tx that did not call the token are allowance spends", () => {
    const s = allowanceSpends(ROUTER, [{ token: TOKEN, from: OWNER, to: POOL, amount: "5", logIndex: 1 }], kinds);
    expect(s).toEqual([{ token: TOKEN, owner: OWNER, amount: "5", logIndex: 1 }]);
  });
  it("direct token.transfer, contract senders, delegated EOAs and mints are excluded", () => {
    expect(allowanceSpends(TOKEN, [{ token: TOKEN, from: OWNER, to: POOL, amount: "5", logIndex: 1 }], kinds)).toEqual([]);
    expect(allowanceSpends(ROUTER, [{ token: TOKEN, from: ROUTER, to: POOL, amount: "5", logIndex: 1 }], kinds)).toEqual([]);
    expect(allowanceSpends(ROUTER, [{ token: TOKEN, from: A(0x0d), to: POOL, amount: "5", logIndex: 1 }], kinds)).toEqual([]);
    expect(allowanceSpends(ROUTER, [{ token: TOKEN, from: A(0), to: POOL, amount: "5", logIndex: 1 }], kinds)).toEqual([]);
  });
});

const appr = (block: number, over: Partial<ApprovalLog> = {}): ApprovalLog => ({
  tx: H(block), at: { block, position: 0, logIndex: 0 }, token: TOKEN, owner: OWNER, spender: ROUTER, value: MAX, txFrom: OWNER, isSpendUpdate: false, ...over,
});

describe("operative approval", () => {
  const spendAt = { block: 100, position: 2, logIndex: 4 };
  it("picks the latest grant before the spend, skipping allowance updates emitted by spends", () => {
    const op = operativeApproval([appr(90), appr(95, { isSpendUpdate: true, txFrom: OTHER }), appr(120)], spendAt, ROUTER);
    expect(op?.grant.at.block).toBe(90);
    expect(op?.skippedUpdates).toBe(1);
  });
  it("ignores approvals to other spenders and approvals after the spend", () => {
    expect(operativeApproval([appr(90, { spender: OTHER }), appr(101)], spendAt, ROUTER)).toBeNull();
  });
  it("confidence is high when the grant covers the amount, medium when its value is too small", () => {
    const spend = { token: TOKEN, owner: OWNER, amount: "1000", logIndex: 4 };
    expect(approvalEnabled(spend, spendAt, { grant: appr(90), skippedUpdates: 0 }, "T").confidence).toBe("high");
    const low = approvalEnabled(spend, spendAt, { grant: appr(90, { value: "10" }), skippedUpdates: 0 }, "T");
    expect(low.confidence).toBe("medium");
    expect(low.provenance).toBe("inferred");
    expect(low.rationale).toMatch(/below the amount moved/);
  });
});

describe("approval used later", () => {
  const grant = { at: { block: 100, position: 1, logIndex: 0 }, token: TOKEN, owner: OWNER, spender: ROUTER, logIndex: 0 };
  const cand = (over = {}) => ({ tx: H(1), at: { block: 102, position: 0, logIndex: 3 }, to: ROUTER as Hex | null, from: OWNER, participants: [] as Hex[], transferLogIndex: 3, amount: "5", ...over });
  it("links an owner-signed call to the approved router (router pulls under the allowance)", () => {
    expect(approvalUsed(grant, cand(), null, "T")?.type).toBe("approval-used");
  });
  it("rejects direct transfers, uninvolved spenders, superseded approvals and earlier transactions", () => {
    expect(approvalUsed(grant, cand({ to: TOKEN }), null, "T")).toBeNull();
    expect(approvalUsed(grant, cand({ to: OTHER }), null, "T")).toBeNull();
    expect(approvalUsed(grant, cand(), { block: 101, position: 0, logIndex: 0 }, "T")).toBeNull();
    expect(approvalUsed(grant, cand({ at: { block: 99, position: 0, logIndex: 0 } }), null, "T")).toBeNull();
  });
});

describe("pool state dependencies", () => {
  const t = (n: number, block: number, over: Partial<PoolTouch> = {}): PoolTouch => ({
    tx: H(n), at: { block, position: 0, logIndex: 0 }, from: A(n), to: ROUTER, pool: POOL, kind: "swap", dir: "0to1", label: "pool", ...over,
  });
  it("links earlier and later changes to the same pool, derived and high confidence", () => {
    const rels = poolStateRelationships([t(1, 100)], [t(2, 99), t(3, 101), t(4, 101, { pool: A(0xee) })]);
    expect(rels.map((r) => [r.type, r.tx])).toEqual([["pool-state-before", H(2)], ["pool-state-after", H(3)]]);
    expect(rels.every((r) => r.provenance === "derived" && r.confidence === "high")).toBe(true);
  });
  it("flags a possible sandwich only for the same actor, same direction before and opposite after", () => {
    const bot = A(0x99);
    const rels = poolStateRelationships([t(1, 100)], [t(2, 99, { from: bot, to: A(0x98) }), t(3, 101, { from: bot, to: A(0x98), dir: "1to0" })]);
    const s = rels.find((r) => r.type === "possible-sandwich");
    expect(s?.provenance).toBe("inferred");
    expect(s?.confidence).toBe("medium");
    // Different actors: no sandwich.
    expect(poolStateRelationships([t(1, 100)], [t(2, 99, { from: bot, to: A(0x98) }), t(3, 101, { from: A(0x55), to: A(0x56), dir: "1to0" })]).some((r) => r.type === "possible-sandwich")).toBe(false);
    // Same actor but same direction after: no sandwich.
    expect(poolStateRelationships([t(1, 100)], [t(2, 99, { from: bot, to: A(0x98) }), t(3, 101, { from: bot, to: A(0x98) })]).some((r) => r.type === "possible-sandwich")).toBe(false);
  });
  it("only the adjacent pool change is a direct dependency; farther ones are indirect, with the distance", () => {
    const rels = poolStateRelationships([t(1, 100)], [t(2, 99), t(5, 98), t(6, 97), t(3, 101), t(4, 102)]);
    const by = (tx: string) => rels.find((r) => r.tx === tx)!;
    expect(by(H(2))).toMatchObject({ confidence: "high", summary: expect.stringMatching(/^Previous swap .*executed against the pool state it left$/) });
    expect(by(H(5))).toMatchObject({ confidence: "medium", summary: expect.stringMatching(/\(1 other pool change in between\); it shaped the state .* only indirectly$/) });
    expect(by(H(6)).summary).toMatch(/\(2 other pool changes in between\)/);
    expect(by(H(3))).toMatchObject({ confidence: "high", summary: expect.stringMatching(/^Next swap /) });
    expect(by(H(4))).toMatchObject({ confidence: "medium", summary: expect.stringMatching(/depended on this transaction's changes only indirectly$/) });
  });
  it("a shared router is not one actor: different users trading through it are not a sandwich", () => {
    // This tx and both neighbours call the same router; the signers are all different.
    const rels = poolStateRelationships([t(1, 100)], [t(2, 99, { from: A(0x50) }), t(3, 101, { from: A(0x51), dir: "1to0" })]);
    expect(rels.some((r) => r.type === "possible-sandwich")).toBe(false);
  });
  it("one bot contract used by different signers around this swap is still flagged", () => {
    const BOT = A(0x77);
    const rels = poolStateRelationships([t(1, 100)], [t(2, 99, { from: A(0x60), to: BOT }), t(3, 101, { from: A(0x61), to: BOT, dir: "1to0" })]);
    expect(rels.find((r) => r.type === "possible-sandwich")?.confidence).toBe("medium");
  });
  it("swap direction follows each protocol's sign convention", () => {
    expect(swapDirection("v3.swap", { amount0: "5", amount1: "-4" })).toBe("0to1");
    expect(swapDirection("v4.swap", { amount0: "-5", amount1: "4" })).toBe("0to1");
    expect(swapDirection("v2.swap", { amount0In: "0", amount1In: "3" })).toBe("1to0");
  });
});

describe("positions and asset continuity", () => {
  it("same position NFT events are verified links, excluding this transaction", () => {
    const rels = positionRelationships(A(1), "7", { block: 100, position: 0, logIndex: -1 }, [
      { tx: H(1), at: { block: 90, position: 0, logIndex: 0 }, kind: "mint" },
      { tx: H(2), at: { block: 100, position: 0, logIndex: 1 }, kind: "increase" },
      { tx: H(3), at: { block: 110, position: 0, logIndex: 0 }, kind: "decrease" },
    ], H(2));
    expect(rels.map((r) => [r.direction, r.provenance])).toEqual([["before", "verified"], ["after", "verified"]]);
  });
  it("asset continuity is inferred: medium only on an exact amount, otherwise low", () => {
    const other = { tx: H(5), at: { block: 101, position: 0, logIndex: 0 }, amount: "100", counterparty: OTHER };
    expect(assetLink("asset-outflow", OWNER, "T", "100", 1, other).confidence).toBe("medium");
    const low = assetLink("asset-outflow", OWNER, "T", "99", 1, other);
    expect(low.confidence).toBe("low");
    expect(low.rationale).toMatch(/fungible/);
  });
});

describe("archive allowance check (optional provider)", () => {
  const spendAt = { block: 100, position: 2, logIndex: 4 };
  const rel = () => approvalEnabled({ token: TOKEN, owner: OWNER, amount: "50", logIndex: 4 }, spendAt, { grant: appr(90), skippedUpdates: 0 }, "T");
  it("a covering allowance keeps confidence and adds archive evidence", () => {
    const r = withAllowanceCheck(rel(), 100n, "50", 99);
    expect(r.verification?.outcome).toBe("consistent");
    expect(r.confidence).toBe("high");
    expect(r.evidence.at(-1)?.ref).toBe("archive:allowance@99");
  });
  it("an insufficient allowance lowers confidence to low", () => {
    const r = withAllowanceCheck(rel(), 10n, "50", 99);
    expect(r.verification?.outcome).toBe("inconsistent");
    expect(r.confidence).toBe("low");
  });
  it("an unreadable allowance changes nothing but the verification status", () => {
    const base = rel();
    const r = withAllowanceCheck(base, null, "50", 99);
    expect(r.verification?.outcome).toBe("unavailable");
    expect(r.confidence).toBe(base.confidence);
    expect(r.evidence).toEqual(base.evidence);
  });
});
