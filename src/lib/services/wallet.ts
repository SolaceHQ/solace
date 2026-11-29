import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { rpc, rpcBatch, rpcHost } from "@/lib/chain/rpc";
import { attachIdentities } from "@/lib/tokens/enrich";
import { getAccountKinds, getHead, getTokenMetas, hexToNum, type RpcBlock } from "@/lib/chain/reads";
import { TOPIC } from "@/lib/decode/signatures";
import { parseWalletTransfers, summarizeTransfers, type RawTransferLog, type WalletReport } from "@/lib/reconstruct/wallet";
import type { Hex } from "@/lib/reconstruct/types";
import { cache, TTL } from "@/lib/server/cache";
import { DataSourceError, isDataSourceError } from "@/lib/chain/errors";

const MAX_TRANSFERS = 500;
const MAX_SPLIT_DEPTH = 3;
const HEAD_MARGIN = 64;
const MAX_TIMESTAMP_BLOCKS = 60;
/** Metadata and account type are read for at most this many tokens / counterparties. */
const MAX_TOKEN_METAS = 40;
const MAX_COUNTERPARTY_KINDS = 40;
const MAX_COUNTERPARTIES_LISTED = 100;
export const MAX_WALLET_WINDOWS = 4;

/**
 * Upper bound of upstream calls one wallet scan can make, from the limits above:
 * head 1, balance + nonce 2, logs (windows x 2 directions x a full split tree of 1+2+4+8),
 * own account type 1, timestamps, token metadata, counterparty types, own token metadata, and
 * uid() for official tokens. Metadata and uid() normally take one Multicall3 call each; the bound
 * also covers the fallback to individual calls (3 per token) after a failed multicall attempt.
 * The route's per-request cap is this bound.
 */
export const WALLET_MAX_UPSTREAM_CALLS =
  1 + 2 + MAX_WALLET_WINDOWS * 2 * (2 ** (MAX_SPLIT_DEPTH + 1) - 1) + 1 + MAX_TIMESTAMP_BLOCKS + (1 + MAX_TOKEN_METAS * 3) + MAX_COUNTERPARTY_KINDS + (1 + 3) + (1 + MAX_TOKEN_METAS + 1);

/** eth_getLogs that halves the range when the RPC's 10,000-result cap is exceeded (busy addresses). */
async function getLogsSplitting(network: NetworkId, lo: number, hi: number, topics: (string | null)[], depth: number, windows: number): Promise<RawTransferLog[]> {
  try {
    return await rpc<RawTransferLog[]>(network, "eth_getLogs", [{ fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}`, topics }]);
  } catch (e) {
    if (isDataSourceError(e) && e.code === "RANGE_TOO_LARGE" && depth < MAX_SPLIT_DEPTH && hi > lo) {
      const mid = Math.floor((lo + hi) / 2);
      const [a, b] = await Promise.all([
        getLogsSplitting(network, lo, mid, topics, depth + 1, windows),
        getLogsSplitting(network, mid + 1, hi, topics, depth + 1, windows),
      ]);
      return a.concat(b);
    }
    if (isDataSourceError(e) && e.code === "RANGE_TOO_LARGE") {
      // Advice must be actionable at the current setting: with one window, fewer windows cannot help.
      throw new DataSourceError(
        "RANGE_TOO_LARGE",
        windows > 1
          ? "This address has more token transfers in this range than the public RPC returns, even after splitting it. Try fewer windows, or use Full history."
          : "This address has more token transfers in this block window than the public RPC returns, even after splitting it. Use Full history for this address.",
        "rpc",
        422,
      );
    }
    throw e;
  }
}

/**
 * Identical scans (same wallet, windows and starting point) within this window share one result:
 * simultaneous requests join the in-flight scan and repeats are served from cache, costing no
 * upstream calls. Short, because the report includes the current balance and nonce; the page shows
 * when the report was retrieved.
 */
export const WALLET_REPORT_TTL_MS = 15_000;

export async function walletReport(network: NetworkId, address: Hex, opts: { windows: number; before: number | null }): Promise<WalletReport> {
  return cache.wrap(`wallet:${network}:${address}:${opts.windows}:${opts.before ?? "latest"}`, WALLET_REPORT_TTL_MS, () => buildWalletReport(network, address, opts));
}

async function buildWalletReport(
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
            const fetcher = () => getLogsSplitting(network, lo, hi, topics, 0, opts.windows);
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
  const summary = summarizeTransfers(all, MAX_TRANSFERS);
  const transfers = summary.transfers;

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

  const { counterparties, tokenFlows } = summary;
  // Metadata for the most active tokens (flows are sorted by transfer count).
  const tokenAddrs = tokenFlows.map((f) => f.token);
  const [tokens, counterpartyKinds, selfToken] = await Promise.all([
    getTokenMetas(network, tokenAddrs.slice(0, MAX_TOKEN_METAS)),
    getAccountKinds(network, counterparties.filter((c) => !c.isZero).slice(0, MAX_COUNTERPARTY_KINDS).map((c) => c.address)),
    kinds[address] === "contract" ? getTokenMetas(network, [address]) : Promise.resolve({} as Record<string, never>),
  ]);
  const identified = await attachIdentities(network, { ...tokens, ...(selfToken[address] ? { [address]: selfToken[address] } : {}) });
  const st = identified.tokens[address];

  const limitations = [
    `Covers ERC-20 and ERC-721 Transfer events in blocks ${fromBlock.toLocaleString("en-US")} to ${toBlock.toLocaleString("en-US")} only. The public RPC limits log queries to ${span.toLocaleString("en-US")} blocks, so history is scanned in windows.`,
    "Native ETH transfers and plain contract calls are not indexed by the RPC and are not included in this scan.",
    "Counterparty relationships are observed token transfers. They do not imply common ownership.",
  ];
  if (all.length > MAX_TRANSFERS)
    limitations.push(`The transfer list shows the most recent ${MAX_TRANSFERS} of ${all.length} transfers in range. Counterparties and token flows include all ${all.length}.`);
  if (tokenAddrs.length > MAX_TOKEN_METAS) limitations.push(`Token metadata was loaded for the ${MAX_TOKEN_METAS} most active of ${tokenAddrs.length} tokens; others show raw amounts.`);
  if (counterparties.length > MAX_COUNTERPARTIES_LISTED)
    limitations.push(`The counterparty list shows the ${MAX_COUNTERPARTIES_LISTED} most active of ${counterparties.length} counterparties. Token flows and the transfer count include all of them.`);

  return {
    schema: "solace.wallet.v1",
    network,
    chainId: cfg.chainId,
    address,
    kind: kinds[address] ?? "unknown",
    balanceWei: state[0].ok ? BigInt(state[0].value).toString() : null,
    nonce: state[1].ok ? hexToNum(state[1].value) : null,
    token: st && (st.symbol || st.name || st.identity?.status === "official") ? st : null,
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
    counterparties: counterparties.slice(0, MAX_COUNTERPARTIES_LISTED),
    tokenFlows,
    totals: { ...summary.totals, counterparties: counterparties.length },
    tokens: Object.fromEntries(Object.entries(identified.tokens).filter(([a]) => a in tokens)),
    counterpartyKinds,
    limitations,
    tokenRegistry: {
      source: identified.registry.source,
      fetchedAt: identified.registry.fetchedAt,
      snapshotDate: identified.registry.snapshotDate,
      officialCount: identified.registry.tokens.length,
      error: identified.registry.error,
    },
    source: { rpcHost: rpcHost(network), fetchedAt: new Date().toISOString() },
  };
}
