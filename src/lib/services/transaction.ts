import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError, isDataSourceError } from "@/lib/chain/errors";
import { getAccountKinds, getBlock, getBlockReceipts, getHead, getPoolTokens, getTokenMetas, getTxAndReceipt, getV4PoolCurrencies, hexToNum, type RpcTx } from "@/lib/chain/reads";
import { archiveStateSource, FALLBACK_TEXT, transferHistorySource } from "@/lib/chain/providers/resolve";
import { expectedDelta, transferCheck, type BlockTxLite, type CrossCheck, type InternalLite } from "@/lib/reconstruct/crosscheck";
import { rpcHost } from "@/lib/chain/rpc";
import { attachIdentities } from "@/lib/tokens/enrich";
import { analyze, reconstruct, type InternalTransferInput, type V4PoolInfo } from "@/lib/reconstruct/transaction";
import type { Hex, TxReconstruction } from "@/lib/reconstruct/types";

const MAX_CROSSCHECK_ADDRESSES = 6;

/**
 * Internal ETH for one transaction from the optional provider, cross-checked against archive
 * balances where possible. Never throws for provider problems: returns the fallback reason.
 */
async function internalEth(network: NetworkId, hash: Hex, blockNum: number, head: number, success: boolean): Promise<{ internal: InternalTransferInput[]; sources: NonNullable<TxReconstruction["sources"]> }> {
  const provider = transferHistorySource(network, head);
  if (!provider) return { internal: [], sources: { internalTransfers: { status: "unavailable", reason: "not-configured", detail: FALLBACK_TEXT["not-configured"] } } };
  if (!success) return { internal: [], sources: { internalTransfers: { status: "included", source: "alchemy", count: 0, confirmed: 0, inconclusive: 0 } } };
  const res = await provider.internalTransfersInBlock(blockNum);
  if (!res.ok) return { internal: [], sources: { internalTransfers: { status: "unavailable", reason: res.reason, detail: FALLBACK_TEXT[res.reason] ?? res.detail } } };
  const mine = res.data.filter((t) => t.hash === hash && t.to && BigInt(t.amount) > 0n);
  const checks = new Map<string, CrossCheck>();
  const archive = archiveStateSource(network);
  const endpoints = [...new Set(mine.flatMap((t) => [t.from, t.to!]))];
  if (archive && mine.length && endpoints.length <= MAX_CROSSCHECK_ADDRESSES) {
    try {
      const [full, receipts] = await Promise.all([getBlock(network, blockNum, true), getBlockReceipts(network, blockNum)]);
      if (full && receipts) {
        const byHash = new Map(receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
        const txs: BlockTxLite[] = (full.transactions as RpcTx[]).map((t) => {
          const rc = byHash.get(t.hash.toLowerCase());
          return { hash: t.hash, from: t.from, to: t.to, value: BigInt(t.value), success: rc?.status === "0x1", feeWei: rc ? BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) : 0n };
        });
        const all: InternalLite[] = res.data.filter((t) => t.to).map((t) => ({ hash: t.hash, from: t.from, to: t.to!, amount: BigInt(t.amount) }));
        for (const a of endpoints) {
          const [b0, b1] = await Promise.all([archive.balance(a, blockNum - 1), archive.balance(a, blockNum)]);
          if (!b0.ok || !b1.ok) {
            checks.set(a, "not-checked");
            continue;
          }
          checks.set(a, BigInt(b1.data) - BigInt(b0.data) === expectedDelta(a, txs, all) ? "confirmed" : "inconclusive");
        }
      }
    } catch (e) {
      if (isDataSourceError(e) && e.code === "REQUEST_TOO_EXPENSIVE") throw e;
      // Cross-check is best effort; transfers stay marked as indexed.
    }
  }
  const internal: InternalTransferInput[] = mine.map((t) => ({ from: t.from, to: t.to!, amount: t.amount, traceAddress: t.traceAddress, crossCheck: transferCheck(t.from, t.to!, checks) }));
  return {
    internal,
    sources: {
      internalTransfers: {
        status: "included",
        source: "alchemy",
        count: internal.length,
        confirmed: internal.filter((t) => t.crossCheck === "confirmed").length,
        inconclusive: internal.filter((t) => t.crossCheck === "inconclusive").length,
      },
    },
  };
}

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

  const blockNum = hexToNum(receipt.blockNumber);
  const head = await getHead(network);
  const { internal, sources } = await internalEth(network, tx.hash.toLowerCase() as Hex, blockNum, head, receipt.status === "0x1");
  const analysis = analyze(tx, receipt, internal);
  const [block, kinds, tokens, poolTokens] = await Promise.all([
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
    sources,
    tokenRegistry: { source: registry.source, fetchedAt: registry.fetchedAt, snapshotDate: registry.snapshotDate, officialCount: registry.tokens.length, error: registry.error },
    poolTokens,
    v4Pools,
    v4LookupFailed,
    rpcHost: rpcHost(network),
    fetchedAt: new Date().toISOString(),
  });
}
