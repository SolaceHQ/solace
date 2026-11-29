import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError } from "@/lib/chain/errors";
import { getBlock, getBlockReceipts, getHead, hexToNum, type RpcBlock, type RpcReceipt, type RpcTx } from "@/lib/chain/reads";
import { withRpcFallback, type RpcSource } from "@/lib/chain/fallback";
import { cache } from "@/lib/server/cache";
import { LIVE_CACHE_MS } from "@/config/polling";
import { lookupFunction } from "@/lib/decode/signatures";
import type { Hex } from "@/lib/reconstruct/types";

export interface BlockTxRow {
  hash: Hex;
  index: number;
  from: Hex;
  to: Hex | null;
  value: string;
  selector: Hex | null;
  method: string | null;
  status: "success" | "reverted" | "unknown";
  gasUsed: string | null;
  logCount: number | null;
  isSystem: boolean;
}

export interface BlockReport {
  schema: "solace.block.v1";
  network: NetworkId;
  number: number;
  hash: Hex;
  parentHash: Hex;
  timestamp: number;
  gasUsed: string;
  gasLimit: string;
  baseFeePerGas: string | null;
  l1BlockNumber: number | null;
  head: number;
  transactions: BlockTxRow[];
  receiptsAvailable: boolean;
  /** The one source every field of this report came from; role "fallback" is disclosed in the UI. */
  source: RpcSource & { fetchedAt: string };
}

/** Arbitrum system transactions originate from 0x00...0a4b05 (ArbOS). Verified on chain. */
const ARBOS = "0x00000000000000000000000000000000000a4b05";

/**
 * Block report. "latest" is the polled live view (Overview, Transactions): it reads the latest
 * block directly (2 calls: block + receipts, no separate eth_blockNumber) and the whole report is
 * cached for LIVE_CACHE_MS.latestBlock, so every view and client polling within that time shares
 * one upstream fetch, and simultaneous requests join the one in flight.
 */
export async function blockReport(network: NetworkId, id: number | "latest"): Promise<BlockReport> {
  if (id === "latest") return cache.wrap(`blocklatest:${network}`, LIVE_CACHE_MS.latestBlock, () => readReport(network, "latest"));
  return readReport(network, id);
}

async function readReport(network: NetworkId, id: number | "latest"): Promise<BlockReport> {
  const { value, source } = await withRpcFallback(network, async (role) => {
    let head: number;
    let block: RpcBlock | null;
    if (id === "latest") {
      block = await getBlock(network, "latest", true, role);
      if (!block) throw new DataSourceError("UPSTREAM_ERROR", "Could not read the latest block.", "rpc");
      head = hexToNum(block.number);
    } else {
      head = await getHead(network, role);
      if (id > head) throw new DataSourceError("NOT_FOUND", `Block ${id} has not been produced yet (head is ${head}).`, "rpc", 404);
      block = await getBlock(network, id, true, role);
      if (!block) throw new DataSourceError("NOT_FOUND", `Block ${id} not found on ${NETWORKS[network].name}.`, "rpc", 404);
    }
    const num = hexToNum(block.number);
    let receipts: RpcReceipt[] | null = null;
    try {
      receipts = await getBlockReceipts(network, num, role);
    } catch {
      // Receipts are optional here: the report says receiptsAvailable=false and shows no status.
      receipts = null;
    }
    return { head, block, receipts };
  });
  return toReport(network, value.head, value.block, value.receipts, source);
}

function toReport(network: NetworkId, head: number, block: RpcBlock, receipts: RpcReceipt[] | null, source: RpcSource): BlockReport {
  const byHash = new Map((receipts ?? []).map((r) => [r.transactionHash?.toLowerCase(), r]));
  const txs = (block.transactions as RpcTx[]).map((t): BlockTxRow => {
    const r = byHash.get(t.hash.toLowerCase());
    const sel = t.input && t.input.length >= 10 ? (t.input.slice(0, 10).toLowerCase() as Hex) : null;
    return {
      hash: t.hash.toLowerCase() as Hex,
      index: hexToNum(t.transactionIndex),
      from: t.from.toLowerCase() as Hex,
      to: t.to ? (t.to.toLowerCase() as Hex) : null,
      value: BigInt(t.value).toString(),
      selector: sel,
      method: sel ? (lookupFunction(sel)?.name ?? null) : null,
      status: r ? (r.status === "0x1" ? "success" : "reverted") : "unknown",
      gasUsed: r ? BigInt(r.gasUsed).toString() : null,
      logCount: r ? r.logs.length : null,
      isSystem: t.from.toLowerCase() === ARBOS,
    };
  });
  return {
    schema: "solace.block.v1",
    network,
    number: hexToNum(block.number),
    hash: block.hash,
    parentHash: block.parentHash,
    timestamp: hexToNum(block.timestamp),
    gasUsed: BigInt(block.gasUsed).toString(),
    gasLimit: BigInt(block.gasLimit).toString(),
    baseFeePerGas: block.baseFeePerGas ? BigInt(block.baseFeePerGas).toString() : null,
    l1BlockNumber: block.l1BlockNumber ? hexToNum(block.l1BlockNumber) : null,
    head,
    transactions: txs,
    receiptsAvailable: receipts !== null,
    source: { ...source, fetchedAt: new Date().toISOString() },
  };
}
