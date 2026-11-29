import { describe, expect, it } from "vitest";
import { aggregateCounterparties, aggregateTokenFlows, parseWalletTransfers, summarizeTransfers, type WalletReport, type WalletTransfer } from "./wallet";
import { walletReportMarkdown } from "@/lib/client/report";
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

  it("totals count every counterparty, not just the displayed list", () => {
    const t: WalletTransfer[] = Array.from({ length: 7 }, (_, i) => ({
      txHash: `0x${String(i).padStart(64, "0")}` as `0x${string}`,
      logIndex: i,
      blockNumber: 100 - i,
      timestamp: null,
      token: "0x00000000000000000000000000000000000000aa",
      standard: "erc20",
      direction: "in",
      counterparty: `0x${String(i + 1).padStart(40, "0")}` as `0x${string}`,
      amount: "1",
      tokenId: null,
    }));
    const s = summarizeTransfers(t, 3);
    expect(s.totals).toEqual({ transfers: 7, displayed: 3, counterparties: 7 });
  });
});

describe("wallet Markdown export", () => {
  const base = {
    schema: "solace.wallet.v1",
    network: "mainnet",
    chainId: 4663,
    address: "0x1111111111111111111111111111111111111111",
    kind: "eoa",
    balanceWei: "0",
    nonce: 0,
    token: null,
    head: 1,
    scan: { fromBlock: 1, toBlock: 2, fromTimestamp: null, toTimestamp: null, windows: 1, blocksPerWindow: 30000, nextBefore: 0, complete: false },
    transfers: [],
    transfersTruncated: false,
    counterpartyKinds: {},
    limitations: [],
    tokenRegistry: null,
    source: { rpcHost: "test", fetchedAt: "2026-11-29T00:00:00.000Z" },
  } as const;

  it("formats NFT flows as counts, as the page does, even if the contract reports decimals", () => {
    const md = walletReportMarkdown({
      ...base,
      counterparties: [],
      tokenFlows: [{ token: "0x00000000000000000000000000000000000000bb", standard: "erc721", inTotal: "3", outTotal: "1", net: "2", transfers: 4 }],
      tokens: { "0x00000000000000000000000000000000000000bb": { address: "0x00000000000000000000000000000000000000bb", name: "Pics", symbol: "PIC", decimals: 18, source: "contract-call" } },
      totals: { transfers: 4, displayed: 4, counterparties: 0 },
    } as unknown as WalletReport);
    expect(md).toContain("| PIC | 3 | 1 | 2 | 4 |");
  });

  it("states when the counterparty table is limited", () => {
    const cps = Array.from({ length: 60 }, (_, i) => ({ address: `0x${String(i).padStart(40, "0")}`, inCount: 1, outCount: 0, tokens: [], txHashes: [], firstBlock: 1, lastBlock: 1, isZero: false }));
    const md = walletReportMarkdown({ ...base, counterparties: cps, tokenFlows: [], tokens: {}, totals: { transfers: 60, displayed: 60, counterparties: 240 } } as unknown as WalletReport);
    expect(md).toContain("The 50 most active of 240 counterparties in the scanned range.");
  });
});
