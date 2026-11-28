import "server-only";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError } from "@/lib/chain/errors";
import { getHead, hexToNum, type RpcBlock } from "@/lib/chain/reads";
import { rpcBatch, rpcHost } from "@/lib/chain/rpc";
import { cache, TTL } from "@/lib/server/cache";
import { classifyFinality, type BatchSignal, type FinalityStatus, type FinalityTags } from "@/lib/finality/classify";
import type { Hex } from "@/lib/reconstruct/types";

/** Arbitrum NodeInterface virtual contract (listed on Robinhood's Protocol Contracts page). */
export const NODE_INTERFACE = "0x00000000000000000000000000000000000000C8";
const niAbi = parseAbi([
  "function findBatchContainingBlock(uint64 blockNum) view returns (uint64 batch)",
  "function getL1Confirmations(bytes32 blockHash) view returns (uint64 confirmations)",
]);

export interface FinalityReport extends FinalityStatus {
  network: NetworkId;
  checkedAt: string;
  rpcHost: string;
}

export async function finalityFor(network: NetworkId, blockNumber: number): Promise<FinalityReport> {
  const done = cache.get<FinalityReport>(`finality:${network}:${blockNumber}`);
  if (done) return done;
  const head = await getHead(network);
  if (blockNumber > head) throw new DataSourceError("NOT_FOUND", `Block ${blockNumber} has not been produced yet.`, "rpc", 404);

  const [safeR, finR, blockR, batchR] = await rpcBatch<unknown>(network, [
    { method: "eth_getBlockByNumber", params: ["safe", false] },
    { method: "eth_getBlockByNumber", params: ["finalized", false] },
    { method: "eth_getBlockByNumber", params: [`0x${blockNumber.toString(16)}`, false] },
    { method: "eth_call", params: [{ to: NODE_INTERFACE, data: encodeFunctionData({ abi: niAbi, functionName: "findBatchContainingBlock", args: [BigInt(blockNumber)] }) }, "latest"] },
  ]);
  const tagNum = (r: typeof safeR) => (r.ok && r.value ? hexToNum((r.value as RpcBlock).number) : null);
  const tags: FinalityTags = { safe: tagNum(safeR), finalized: tagNum(finR) };
  const block = blockR.ok ? (blockR.value as RpcBlock | null) : null;
  if (blockR.ok && !block) throw new DataSourceError("NOT_FOUND", `Block ${blockNumber} not found on ${NETWORKS[network].name}.`, "rpc", 404);

  let batch: BatchSignal;
  if (batchR.ok) {
    batch = { status: "ok", batch: decodeFunctionResult({ abi: niAbi, functionName: "findBatchContainingBlock", data: batchR.value as Hex }).toString(), l1Confirmations: null };
  } else {
    // A revert is the documented "no batch contains this block yet" answer.
    batch = { status: batchR.error === "EXECUTION_REVERTED" ? "no-batch" : "error", batch: null, l1Confirmations: null };
  }
  if (batch.status === "ok" && block) {
    const [conf] = await rpcBatch<Hex>(network, [
      { method: "eth_call", params: [{ to: NODE_INTERFACE, data: encodeFunctionData({ abi: niAbi, functionName: "getL1Confirmations", args: [block.hash] }) }, "latest"] },
    ]);
    if (conf.ok) batch.l1Confirmations = decodeFunctionResult({ abi: niAbi, functionName: "getL1Confirmations", data: conf.value }).toString();
  }

  const status = classifyFinality(blockNumber, tags, batch);
  const report: FinalityReport = { ...status, network, checkedAt: new Date().toISOString(), rpcHost: rpcHost(network) };
  // Ethereum finality is irreversible: cache it. Earlier stages change, so cache only briefly.
  cache.set(`finality:${network}:${blockNumber}`, report, status.stage === "finalized" ? TTL.immutable : 10_000);
  return report;
}
