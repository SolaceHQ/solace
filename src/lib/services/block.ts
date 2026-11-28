import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError } from "@/lib/chain/errors";
import { getBlock, getBlockReceipts, getHead, hexToNum, type RpcTx } from "@/lib/chain/reads";
import { rpcHost } from "@/lib/chain/rpc";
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
  source: { rpcHost: string; fetchedAt: string };
}

/** Arbitrum system transactions originate from 0x00...0a4b05 (ArbOS). Verified on chain. */
const ARBOS = "0x00000000000000000000000000000000000a4b05";

export async function blockReport(network: NetworkId, id: number | "latest"): Promise<BlockReport> {
  const head = await getHead(network);
  const num = id === "latest" ? head : id;
  if (num > head) throw new DataSourceError("NOT_FOUND", `Block ${num} has not been produced yet (head is ${head}).`, "rpc", 404);
  const block = await getBlock(network, num, true);
  if (!block) throw new DataSourceError("NOT_FOUND", `Block ${num} not found on ${NETWORKS[network].name}.`, "rpc", 404);
  let receipts: Awaited<ReturnType<typeof getBlockReceipts>> = null;
  try {
    receipts = await getBlockReceipts(network, num);
  } catch {
    receipts = null;
  }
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
    source: { rpcHost: rpcHost(network), fetchedAt: new Date().toISOString() },
  };
}
