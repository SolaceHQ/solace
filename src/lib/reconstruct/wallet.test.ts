import { describe, expect, it } from "vitest";
import { aggregateCounterparties, aggregateTokenFlows, parseWalletTransfers } from "./wallet";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Build wallet-scan input from real recorded receipt logs (v3swap fixture).
const f = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "v3swap.json"), "utf8"));
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const logs = f.receipt.logs
  .filter((l: { topics: string[] }) => l.topics[0] === TRANSFER)
  .map((l: Record<string, string>) => ({ ...l, blockNumber: f.receipt.blockNumber, transactionHash: f.tx.hash }));
const wallet = f.tx.from.toLowerCase();

describe("wallet reconstruction", () => {
  it("parses directions relative to the wallet and de-duplicates", () => {
    const t = parseWalletTransfers(wallet, [...logs, ...logs]);
    const mine = t.filter((x) => x.direction !== "in" || x.counterparty !== wallet);
    expect(t.length).toBe(logs.length);
    expect(mine.length).toBeGreaterThan(0);
    const out = t.filter((x) => x.direction === "out");
    expect(out.every((x) => x.counterparty !== wallet)).toBe(true);
  });

  it("aggregates counterparties and flows deterministically", () => {
    const t = parseWalletTransfers(wallet, logs).filter((x) => x.direction === "out" || x.counterparty);
    const cps = aggregateCounterparties(t);
    expect(cps.every((c) => c.inCount + c.outCount > 0)).toBe(true);
    const flows = aggregateTokenFlows(t);
    for (const fl of flows) expect(BigInt(fl.net)).toBe(BigInt(fl.inTotal) - BigInt(fl.outTotal));
  });
});
