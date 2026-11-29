/**
 * Wallet activity reconstruction from token transfer logs. Pure.
 * Everything here is derived from verified Transfer events within an explicit
 * scanned block range. Nothing outside that range is implied.
 */
import type { Hex, TokenMeta, TokenRegistryInfo } from "./types";

export interface WalletTransfer {
  txHash: Hex;
  logIndex: number;
  blockNumber: number;
  timestamp: number | null;
  token: Hex;
  standard: "erc20" | "erc721";
  direction: "in" | "out" | "self";
  counterparty: Hex;
  amount: string;
  tokenId: string | null;
}

export interface Counterparty {
  address: Hex;
  inCount: number;
  outCount: number;
  tokens: Hex[];
  txHashes: Hex[];
  firstBlock: number;
  lastBlock: number;
  isZero: boolean;
}

export interface TokenFlow {
  token: Hex;
  standard: "erc20" | "erc721";
  inTotal: string;
  outTotal: string;
  net: string;
  transfers: number;
}

export interface RawTransferLog {
  address: string;
  topics: string[];
  data: string;
  logIndex: string;
  blockNumber: string;
  transactionHash: string;
}

const lc = (s: string) => s.toLowerCase() as Hex;

export function parseWalletTransfers(wallet: Hex, logs: RawTransferLog[]): WalletTransfer[] {
  const seen = new Set<string>();
  const out: WalletTransfer[] = [];
  for (const l of logs) {
    const key = `${l.transactionHash}:${l.logIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (l.topics.length !== 3 && l.topics.length !== 4) continue;
    const from = lc(`0x${l.topics[1].slice(-40)}`);
    const to = lc(`0x${l.topics[2].slice(-40)}`);
    const standard = l.topics.length === 4 ? "erc721" : "erc20";
    let amount: string;
    let tokenId: string | null = null;
    try {
      if (standard === "erc721") {
        amount = "1";
        tokenId = BigInt(l.topics[3]).toString();
      } else {
        if (!l.data || l.data === "0x") continue;
        amount = BigInt(l.data.slice(0, 66)).toString();
      }
    } catch {
      continue;
    }
    const direction = from === wallet && to === wallet ? "self" : from === wallet ? "out" : "in";
    out.push({
      txHash: lc(l.transactionHash),
      logIndex: Number.parseInt(l.logIndex, 16),
      blockNumber: Number.parseInt(l.blockNumber, 16),
      timestamp: null,
      token: lc(l.address),
      standard,
      direction,
      counterparty: direction === "out" ? to : from,
      amount,
      tokenId,
    });
  }
  return out.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
}

export function aggregateCounterparties(transfers: WalletTransfer[]): Counterparty[] {
  const m = new Map<Hex, Counterparty>();
  for (const t of transfers) {
    if (t.direction === "self") continue;
    const c = m.get(t.counterparty) ?? {
      address: t.counterparty,
      inCount: 0,
      outCount: 0,
      tokens: [],
      txHashes: [],
      firstBlock: t.blockNumber,
      lastBlock: t.blockNumber,
      isZero: /^0x0{40}$/.test(t.counterparty),
    };
    if (t.direction === "in") c.inCount++;
    else c.outCount++;
    if (!c.tokens.includes(t.token)) c.tokens.push(t.token);
    if (!c.txHashes.includes(t.txHash) && c.txHashes.length < 25) c.txHashes.push(t.txHash);
    c.firstBlock = Math.min(c.firstBlock, t.blockNumber);
    c.lastBlock = Math.max(c.lastBlock, t.blockNumber);
    m.set(t.counterparty, c);
  }
  return [...m.values()].sort((a, b) => b.inCount + b.outCount - (a.inCount + a.outCount));
}

export function aggregateTokenFlows(transfers: WalletTransfer[]): TokenFlow[] {
  const m = new Map<Hex, { standard: "erc20" | "erc721"; i: bigint; o: bigint; n: number }>();
  for (const t of transfers) {
    const cur = m.get(t.token) ?? { standard: t.standard, i: 0n, o: 0n, n: 0 };
    const a = BigInt(t.amount);
    if (t.direction === "in") cur.i += a;
    else if (t.direction === "out") cur.o += a;
    cur.n++;
    m.set(t.token, cur);
  }
  return [...m.entries()]
    .map(([token, v]) => ({
      token,
      standard: v.standard,
      inTotal: v.i.toString(),
      outTotal: v.o.toString(),
      net: (v.i - v.o).toString(),
      transfers: v.n,
    }))
    .sort((a, b) => b.transfers - a.transfers);
}

/**
 * Summaries are computed over ALL transfers in the scanned range; only the
 * displayed list is truncated. (Regression: aggregates previously used the truncated list.)
 */
export function summarizeTransfers(all: WalletTransfer[], maxDisplayed: number) {
  const counterparties = aggregateCounterparties(all);
  const tokenFlows = aggregateTokenFlows(all);
  return {
    transfers: all.slice(0, maxDisplayed),
    counterparties,
    tokenFlows,
    totals: { transfers: all.length, displayed: Math.min(all.length, maxDisplayed), counterparties: counterparties.length },
  };
}

export interface WalletReport {
  schema: "solace.wallet.v1";
  network: string;
  chainId: number;
  address: Hex;
  kind: "eoa" | "delegated" | "contract" | "unknown";
  balanceWei: string | null;
  nonce: number | null;
  token: TokenMeta | null;
  head: number;
  scan: {
    fromBlock: number;
    toBlock: number;
    fromTimestamp: number | null;
    toTimestamp: number | null;
    windows: number;
    blocksPerWindow: number;
    nextBefore: number | null;
    complete: boolean;
  };
  transfers: WalletTransfer[];
  transfersTruncated: boolean;
  counterparties: Counterparty[];
  tokenFlows: TokenFlow[];
  tokens: Record<string, TokenMeta>;
  counterpartyKinds: Record<string, "eoa" | "delegated" | "contract" | "unknown">;
  /**
   * Totals over all transfers in range (counterparties and token flows are computed from these).
   * `counterparties` is the full count; the `counterparties` list may be limited to the most active.
   */
  totals: { transfers: number; displayed: number; counterparties: number };
  limitations: string[];
  tokenRegistry: TokenRegistryInfo | null;
  source: { rpcHost: string; fetchedAt: string };
}
