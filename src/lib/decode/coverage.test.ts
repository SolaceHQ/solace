/**
 * H4: decoding coverage against a recorded mainnet log sample (42,348 logs, 2026-11-28).
 * Guards against regressions in the signature registry and tracks coverage over time.
 */
import { describe, expect, it } from "vitest";
import sample from "./__fixtures__/log-sample-topics.json";
import { IDENTIFIED_EVENTS, lookupEvent, lookupFunction } from "./signatures";

describe("decode coverage on recorded mainnet sample", () => {
  const rows = sample.topics as [string, number, number][];
  const total = rows.reduce((a, [, , c]) => a + c, 0);
  const decoded = rows.filter(([t, n]) => t !== "anon" && lookupEvent(t, n)).reduce((a, [, , c]) => a + c, 0);
  const named = rows.filter(([t, n]) => t !== "anon" && (lookupEvent(t, n) || IDENTIFIED_EVENTS[t])).reduce((a, [, , c]) => a + c, 0);
  const paramCount = (sig: string) => (sig.match(/\((.*)\)/)?.[1] ? sig.match(/\((.*)\)/)![1].split(",").length : 0);
  const argsOnly = rows
    .filter(([t, n]) => !lookupEvent(t, n) && IDENTIFIED_EVENTS[t] && (n === 1 || n === paramCount(IDENTIFIED_EVENTS[t].name) + 1))
    .reduce((a, [, , c]) => a + c, 0);

  // Measured 2026-11-28: semantic 76.6% (was 63.6%), arguments 80.1%, named 84.7%.
  it("semantically decodes at least 76% of logs (was 63.6%)", () => {
    expect(total).toBe(42348);
    expect(decoded / total).toBeGreaterThanOrEqual(0.76);
  });
  it("decodes arguments for at least 80% of logs", () => {
    expect((decoded + argsOnly) / total).toBeGreaterThanOrEqual(0.8);
  });
  it("names at least 84% of logs including signature matches", () => {
    expect(named / total).toBeGreaterThanOrEqual(0.84);
  });
  it("decodes Robinhood stock token scaled transfers (ERC-8056)", () => {
    expect(lookupEvent("0x37e7f0db430edc9dd31bc66f25f8449353aa0818f503b906747dd8f286cd3802", 3)?.key).toBe("stock.transferScaledUI");
  });
  it("decodes identified events only when the layout is unambiguous", async () => {
    const { decodeUnambiguous } = await import("./logs");
    const word = (n: number) => n.toString(16).padStart(64, "0");
    // No indexed params: all in data.
    const args = decodeUnambiguous("BinSwapped(int256,uint256,uint256)", ["0x" + "1".repeat(64)] as `0x${string}`[], `0x${word(5)}${word(6)}${word(7)}`);
    expect(args?.map((a) => a.value)).toEqual(["5", "6", "7"]);
    // Two topics for a 3-param event: layout ambiguous, refuse.
    expect(decodeUnambiguous("Swap(address,address,uint256)", ["0x" + "1".repeat(64), "0x" + "2".repeat(64)] as `0x${string}`[], `0x${word(1)}${word(2)}`)).toBeNull();
  });
  it("recognises V3 router entry points seen on mainnet", () => {
    expect(lookupFunction("0xb858183f")?.name).toBe("exactInput"); // SwapRouter02, seen in recorded tx 0x6780a6f5…
    expect(lookupFunction("0x04e45aaf")?.name).toBe("exactInputSingle");
    expect(lookupFunction("0x3593564c")?.name).toBe("execute");
  });
});
