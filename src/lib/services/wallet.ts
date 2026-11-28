import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { rpc, rpcBatch, rpcHost } from "@/lib/chain/rpc";
import { getAccountKinds, getHead, getTokenMetas, hexToNum, type RpcBlock } from "@/lib/chain/reads";
import { TOPIC } from "@/lib/decode/signatures";
import { aggregateCounterparties, aggregateTokenFlows, parseWalletTransfers, type RawTransferLog, type WalletReport } from "@/lib/reconstruct/wallet";
import type { Hex } from "@/lib/reconstruct/types";
import { cache, TTL } from "@/lib/server/cache";
import { DataSourceError, isDataSourceError } from "@/lib/chain/errors";

const MAX_TRANSFERS = 500;
const MAX_SPLIT_DEPTH = 4;
const HEAD_MARGIN = 64;

/** eth_getLogs that halves the range when the RPC's 10,000-result cap is exceeded (busy addresses). */
async function getLogsSplitting(network: NetworkId, lo: number, hi: number, topics: (string | null)[], depth: number): Promise<RawTransferLog[]> {
  try {
    return await rpc<RawTransferLog[]>(network, "eth_getLogs", [{ fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}`, topics }]);
  } catch (e) {
    if (isDataSourceError(e) && e.code === "RANGE_TOO_LARGE" && depth < MAX_SPLIT_DEPTH && hi > lo) {
      const mid = Math.floor((lo + hi) / 2);
      const [a, b] = await Promise.all([getLogsSplitting(network, lo, mid, topics, depth + 1), getLogsSplitting(network, mid + 1, hi, topics, depth + 1)]);
      return a.concat(b);
    }
    if (isDataSourceError(e) && e.code === "RANGE_TOO_LARGE") {
      throw new DataSourceError("RANGE_TOO_LARGE", "This address has too many transfers to scan with the public RPC in this range. Reduce windows to 1.", "rpc", 422);
    }
    throw e;
  }
}
const MAX_TIMESTAMP_BLOCKS = 60;

export async function walletReport(
  network: NetworkId,
  address: Hex,
  opts: { windows: number; before: number | null },
): Promise<WalletReport> {
  const cfg = NETWORKS[network];
  const head = await getHead(network);
  const span = cfg.maxLogBlockSpan;
  // The public RPC is load-balanced and some nodes trail the head; stay a few seconds behind it.
  const safeHead = Math.max(0, head - HEAD_MARGIN);
  const toBlock = Math.min(opts.before ?? safeHead, safeHead);
  const fromBlock = Math.max(0, toBlock - span * opts.windows + 1);
  const padded = `0x${address.slice(2).padStart(64, "0")}`;

  const [state, logs] = await Promise.all([
    rpcBatch<string>(network, [
      { method: "eth_getBalance", params: [address, "latest"] },
      { method: "eth_getTransactionCount", params: [address, "latest"] },
    ]),
    (async () => {
      const windows: [number, number][] = [];
      for (let hi = toBlock; hi >= fromBlock; hi -= span) windows.push([Math.max(fromBlock, hi - span + 1), hi]);
      const results = await Promise.all(
        windows.flatMap(([lo, hi]) =>
          [
            [TOPIC.transfer, padded],
            [TOPIC.transfer, null, padded],
          ].map((topics) => {
            const key = `wlogs:${network}:${address}:${lo}:${hi}:${topics.length}`;
            const fetcher = () => getLogsSplitting(network, lo, hi, topics, 0);
            // Windows entirely below the head minus a safety margin are immutable.
            return hi < head - 1000 ? cache.wrap(key, TTL.immutable, fetcher) : fetcher();
          }),
        ),
      );
      return results.flat();
    })(),
  ]);

  const kinds = await getAccountKinds(network, [address]);
  const all = parseWalletTransfers(address, logs);
  const transfers = all.slice(0, MAX_TRANSFERS);

  // Timestamps for the scan boundaries and the most recent transfer blocks.
  const blockNums = [...new Set([fromBlock, toBlock, ...transfers.map((t) => t.blockNumber)])].slice(0, MAX_TIMESTAMP_BLOCKS);
  const ts = new Map<number, number>();
  const uncached = blockNums.filter((b) => {
    const hit = cache.get<number>(`ts:${network}:${b}`);
    if (hit !== undefined) ts.set(b, hit);
    return hit === undefined;
  });
  if (uncached.length) {
    const res = await rpcBatch<RpcBlock | null>(
      network,
      uncached.map((b) => ({ method: "eth_getBlockByNumber", params: [`0x${b.toString(16)}`, false] })),
    );
    uncached.forEach((b, i) => {
      const r = res[i];
      if (r.ok && r.value) {
        const t = hexToNum(r.value.timestamp);
        ts.set(b, t);
        cache.set(`ts:${network}:${b}`, t, TTL.immutable);
      }
    });
  }
  for (const t of transfers) t.timestamp = ts.get(t.blockNumber) ?? null;

  const counterparties = aggregateCounterparties(transfers);
  const tokenAddrs = [...new Set(transfers.map((t) => t.token))];
  const [tokens, counterpartyKinds, selfToken] = await Promise.all([
    getTokenMetas(network, tokenAddrs.slice(0, 60)),
    getAccountKinds(network, counterparties.filter((c) => !c.isZero).slice(0, 40).map((c) => c.address)),
    kinds[address] === "contract" ? getTokenMetas(network, [address]) : Promise.resolve({} as Record<string, never>),
  ]);
  const st = selfToken[address];

  const limitations = [
    `Covers ERC-20 and ERC-721 Transfer events in blocks ${fromBlock.toLocaleString("en-US")} to ${toBlock.toLocaleString("en-US")} only. The public RPC limits log queries to ${span.toLocaleString("en-US")} blocks, so history is scanned in windows.`,
    "Native ETH transfers and plain contract calls are not indexed by the RPC and are not included in this scan.",
    "Counterparty relationships are observed token transfers. They do not imply common ownership.",
  ];
  if (all.length > MAX_TRANSFERS) limitations.push(`Showing the most recent ${MAX_TRANSFERS} of ${all.length} transfers in range.`);

  return {
    schema: "solace.wallet.v1",
    network,
    chainId: cfg.chainId,
    address,
    kind: kinds[address] ?? "unknown",
    balanceWei: state[0].ok ? BigInt(state[0].value).toString() : null,
    nonce: state[1].ok ? hexToNum(state[1].value) : null,
    token: st && (st.symbol || st.name) ? st : null,
    head,
    scan: {
      fromBlock,
      toBlock,
      fromTimestamp: ts.get(fromBlock) ?? null,
      toTimestamp: ts.get(toBlock) ?? null,
      windows: opts.windows,
      blocksPerWindow: span,
      nextBefore: fromBlock > 0 ? fromBlock - 1 : null,
      complete: fromBlock === 0,
    },
    transfers,
    transfersTruncated: all.length > MAX_TRANSFERS,
    counterparties: counterparties.slice(0, 100),
    tokenFlows: aggregateTokenFlows(transfers),
    tokens,
    counterpartyKinds,
    limitations,
    source: { rpcHost: rpcHost(network), fetchedAt: new Date().toISOString() },
  };
}
