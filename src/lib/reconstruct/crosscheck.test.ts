import { describe, expect, it } from "vitest";
import { expectedDelta, transferCheck } from "./crosscheck";

const A = "0x" + "aa".repeat(20), B = "0x" + "bb".repeat(20), C = "0x" + "cc".repeat(20);
describe("internal ETH cross-check", () => {
  it("expected delta sums top-level values, fees and all internal transfers in the block", () => {
    const txs = [
      { hash: "0x1", from: A, to: B, value: 100n, success: true, feeWei: 7n },
      { hash: "0x2", from: A, to: B, value: 50n, success: false, feeWei: 3n }, // reverted: fee only
    ];
    const internal = [
      { hash: "0x1", from: B, to: C, amount: 40n },
      { hash: "0x9", from: C, to: A, amount: 5n },
    ];
    expect(expectedDelta(A, txs, internal)).toBe(-100n - 7n - 3n + 5n);
    expect(expectedDelta(B, txs, internal)).toBe(100n - 40n);
    expect(expectedDelta(C, txs, internal)).toBe(40n - 5n);
  });
  it("a transfer is confirmed only when both endpoints are fully explained", () => {
    const m = new Map([[A, "confirmed" as const], [B, "confirmed" as const], [C, "inconclusive" as const]]);
    expect(transferCheck(A, B, m)).toBe("confirmed");
    expect(transferCheck(A, C, m)).toBe("inconclusive");
    expect(transferCheck(A, "0x" + "dd".repeat(20), m)).toBe("not-checked");
  });
});
