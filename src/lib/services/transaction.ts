import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError } from "@/lib/chain/errors";
import { getAccountKinds, getBlock, getHead, getPoolTokens, getTokenMetas, getTxAndReceipt, getV4PoolCurrencies, hexToNum } from "@/lib/chain/reads";
import { rpcHost } from "@/lib/chain/rpc";
import { attachIdentities } from "@/lib/tokens/enrich";
import { analyze, reconstruct, type V4PoolInfo } from "@/lib/reconstruct/transaction";
import type { Hex, TxReconstruction } from "@/lib/reconstruct/types";

/** Bounds metadata fan-out on token-heavy transactions (3 eth_calls per token). */
const MAX_TOKEN_LOOKUPS = 40;

export async function reconstructTransaction(network: NetworkId, hash: Hex): Promise<TxReconstruction> {
  const { tx, receipt, error } = await getTxAndReceipt(network, hash);
  if (error) throw new DataSourceError("UPSTREAM_ERROR", `The RPC could not return this transaction (${error}).`, "rpc");
  if (!tx) {
    throw new DataSourceError("NOT_FOUND", `No transaction with this hash on ${NETWORKS[network].name}.`, "rpc", 404);
  }
  if (!receipt || !tx.blockNumber) {
    throw new DataSourceError("NOT_FOUND", "Transaction is known but not yet included in a block.", "rpc", 404);
  }

  const analysis = analyze(tx, receipt);
  const blockNum = hexToNum(receipt.blockNumber);
  const [head, block, kinds, tokens, poolTokens] = await Promise.all([
    getHead(network),
    getBlock(network, blockNum),
    getAccountKinds(network, analysis.entityAddresses),
    getTokenMetas(network, analysis.tokenAddresses.slice(0, MAX_TOKEN_LOOKUPS)),
    getPoolTokens(network, analysis.v2v3Pools),
  ]);

  // V4 pool currencies; failure degrades confidence instead of failing the reconstruction.
  const v4Pools: Record<string, V4PoolInfo | null> = {};
  let v4LookupFailed = false;
  for (const { poolManager, ids } of analysis.v4) {
    try {
      Object.assign(v4Pools, await getV4PoolCurrencies(network, poolManager, ids, Math.max(blockNum, head - 64)));
    } catch {
      v4LookupFailed = true;
    }
  }
  const extraTokens = Object.values(v4Pools)
    .flatMap((p) => (p ? [p.currency0, p.currency1] : []))
    .concat(Object.values(poolTokens).flatMap((p) => (p ? [p.token0, p.token1] : [])))
    .filter((t) => t !== "0x0000000000000000000000000000000000000000" && !tokens[t]);
  if (extraTokens.length) Object.assign(tokens, await getTokenMetas(network, [...new Set(extraTokens)]));

  const { tokens: identified, registry } = await attachIdentities(network, tokens);

  return reconstruct({
    network,
    chainId: NETWORKS[network].chainId,
    nativeSymbol: NETWORKS[network].nativeSymbol,
    tx,
    receipt,
    blockTimestamp: block ? hexToNum(block.timestamp) : 0,
    head,
    analysis,
    kinds,
    tokens: identified,
    tokenRegistry: { source: registry.source, fetchedAt: registry.fetchedAt, snapshotDate: registry.snapshotDate, officialCount: registry.tokens.length, error: registry.error },
    poolTokens,
    v4Pools,
    v4LookupFailed,
    rpcHost: rpcHost(network),
    fetchedAt: new Date().toISOString(),
  });
}
