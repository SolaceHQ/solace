import "server-only";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { isDataSourceError } from "./errors";
import { rpc, rpcBatch, type BatchItem } from "./rpc";
import type { Hex } from "@/lib/reconstruct/types";

const abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

/** Sub-calls per aggregate3 call. Token metadata reads are cheap views; this stays far below RPC gas caps. */
const CHUNK = 150;

/**
 * Failures that must surface as they are. Retrying the same reads one by one would only
 * multiply load (rate limit, Solace's own capacity, deadline) or break a per-request cap.
 */
const SURFACE = new Set(["RATE_LIMITED", "UPSTREAM_BUSY", "REQUEST_TOO_EXPENSIVE", "TIMEOUT"]);

/**
 * Many view calls ("latest") in one upstream request via Multicall3 aggregate3, with
 * allowFailure on every call: one reverting call never affects the others. The result has the
 * same per-call shape as rpcBatch, so decoders do not change:
 *  - success      -> { ok: true, value: returnData }
 *  - call failed  -> { ok: false, error: "EXECUTION_REVERTED" }
 * If the aggregate call itself fails or returns something malformed, that chunk falls back to
 * individual eth_calls, which give the same answers (Multicall3 runs the same calls at the same block).
 */
export async function multicallView(network: NetworkId, calls: { to: Hex; data: Hex }[]): Promise<BatchItem<Hex>[]> {
  const out: BatchItem<Hex>[] = [];
  for (let i = 0; i < calls.length; i += CHUNK) {
    const chunk = calls.slice(i, i + CHUNK);
    out.push(...(await aggregate(network, chunk)));
  }
  return out;
}

async function aggregate(network: NetworkId, chunk: { to: Hex; data: Hex }[]): Promise<BatchItem<Hex>[]> {
  const data = encodeFunctionData({ abi, functionName: "aggregate3", args: [chunk.map((c) => ({ target: c.to, allowFailure: true, callData: c.data }))] });
  try {
    const raw = await rpc<Hex>(network, "eth_call", [{ to: NETWORKS[network].multicall3, data }, "latest"]);
    const results = decodeFunctionResult({ abi, functionName: "aggregate3", data: raw }) as readonly { success: boolean; returnData: Hex }[];
    if (results.length !== chunk.length) throw new Error("aggregate3 result count mismatch");
    return results.map((r) => (r.success ? { ok: true, value: r.returnData } : { ok: false, error: "EXECUTION_REVERTED" }));
  } catch (e) {
    if (isDataSourceError(e) && SURFACE.has(e.code)) throw e;
    return rpcBatch<Hex>(network, chunk.map((c) => ({ method: "eth_call", params: [{ to: c.to, data: c.data }, "latest"] })), 30);
  }
}
