import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { LIVE_CACHE_MS } from "@/config/polling";
import { rpcBatch, type RpcRole } from "@/lib/chain/rpc";
import { getBlock, hexToNum, type RpcBlock } from "@/lib/chain/reads";
import { cache } from "@/lib/server/cache";
import { DataSourceError, type DataErrorCode } from "@/lib/chain/errors";
import { withRpcFallback } from "@/lib/chain/fallback";

export interface BlockSummary {
  number: number;
  timestamp: number;
  txCount: number;
  gasUsed: string;
}

export interface NetworkStatus {
  schema: "solace.network.v1";
  network: NetworkId;
  expectedChainId: number;
  reportedChainId: number | null;
  chainIdVerified: boolean;
  head: number;
  headTimestamp: number;
  gasPriceWei: string | null;
  /** Average over the sampled span, derived from two block timestamps. */
  avgBlockTimeMs: number | null;
  /** Blocks between the two timestamps used for avgBlockTimeMs (at least SPAN). */
  sampleSpan: number;
  rpcLatencyMs: number;
  /** The most recent RECENT blocks up to recentBlocksHead, newest first. Refreshed less often than head. */
  recentBlocks: BlockSummary[];
  recentBlocksHead: number;
  /** When the recent-blocks window was retrieved (ISO). Older than fetchedAt when served from its cache. */
  recentBlocksFetchedAt: string;
  /** Host that actually served this status (the fallback's host when sourceRole is "fallback"). */
  rpcHost: string;
  sourceRole: RpcRole;
  /** Error code of the primary RPC when a fallback served this status; null otherwise. */
  fallbackReason: DataErrorCode | null;
  /** When head, gas price and chain id were retrieved (ISO). */
  fetchedAt: string;
}

const RECENT = 24;
const SPAN = 10_000;
/** The block-time anchor is reused until it is this many blocks further back than SPAN. */
const ANCHOR_SLACK = 1_000;
/** Block summaries are only needed while they can still be in a recent window. */
const SUMMARY_TTL_MS = 5 * 60_000;

/** Every cache key below is per source role, so a report never mixes primary and fallback data. */
const rk = (network: NetworkId, role: RpcRole) => `${network}${role === "primary" ? "" : ":fb"}`;

/**
 * Live network status. Cost per refresh (one source):
 *  - head part (chain id, gas price, latest block): 3 calls, cached LIVE_CACHE_MS.networkHead
 *  - recent-blocks window: only block summaries not already held, cached LIVE_CACHE_MS.recentBlocks
 *  - block-time anchor: 1 call, reused until it drifts ANCHOR_SLACK blocks
 * Concurrent identical requests share one in-flight fetch (cache.wrap).
 */
export async function networkStatus(network: NetworkId): Promise<NetworkStatus> {
  return cache.wrap(`netstatus:${network}`, LIVE_CACHE_MS.networkHead, async () => {
    const { value, source } = await withRpcFallback(network, (role) => readStatus(network, role));
    return { ...value, rpcHost: source.rpcHost, sourceRole: source.role, fallbackReason: source.fallbackReason, fetchedAt: new Date().toISOString() };
  });
}

const summarize = (b: RpcBlock): BlockSummary => ({
  number: hexToNum(b.number),
  timestamp: hexToNum(b.timestamp),
  txCount: (b.transactions as unknown[]).length,
  gasUsed: BigInt(b.gasUsed).toString(),
});

type StatusCore = Omit<NetworkStatus, "rpcHost" | "sourceRole" | "fallbackReason" | "fetchedAt">;

async function readStatus(network: NetworkId, role: RpcRole): Promise<StatusCore> {
  const t0 = Date.now();
  const base = await rpcBatch<string | RpcBlock>(
    network,
    [
      { method: "eth_chainId", params: [] },
      { method: "eth_gasPrice", params: [] },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
    ],
    20,
    role,
  );
  const latency = Date.now() - t0;
  const latest = base[2].ok ? (base[2].value as RpcBlock) : null;
  if (!latest) {
    console.warn(`[rpc] ${role} eth_getBlockByNumber(latest): ${base[2].ok ? "null result" : base[2].error}`);
    throw new DataSourceError("UPSTREAM_ERROR", "Could not read the latest block.", "rpc");
  }
  const head = hexToNum(latest.number);
  const latestSummary = summarize(latest);
  cache.set(`bsum:${rk(network, role)}:${head}`, latestSummary, SUMMARY_TTL_MS);
  const window = await recentWindow(network, role, latestSummary);
  const anchor = await blockTimeAnchor(network, role, head);
  const reported = base[0].ok ? hexToNum(base[0].value as string) : null;
  return {
    schema: "solace.network.v1",
    network,
    expectedChainId: NETWORKS[network].chainId,
    reportedChainId: reported,
    chainIdVerified: reported === NETWORKS[network].chainId,
    head,
    headTimestamp: latestSummary.timestamp,
    gasPriceWei: base[1].ok ? BigInt(base[1].value as string).toString() : null,
    avgBlockTimeMs: anchor ? Math.round(((latestSummary.timestamp - anchor.timestamp) * 1000) / (head - anchor.number)) : null,
    sampleSpan: anchor ? head - anchor.number : SPAN,
    rpcLatencyMs: latency,
    recentBlocks: window.blocks,
    recentBlocksHead: window.head,
    recentBlocksFetchedAt: window.fetchedAt,
  };
}

/**
 * The RECENT blocks up to the head seen when the window was (re)built, newest first.
 * Rebuilt at most every LIVE_CACHE_MS.recentBlocks; a rebuild fetches only summaries not held yet
 * (with ~126 ms blocks that is usually all of them, so the cadence is what bounds the cost).
 * Blocks the RPC fails to return are left out, never invented.
 */
async function recentWindow(network: NetworkId, role: RpcRole, latest: BlockSummary): Promise<{ head: number; fetchedAt: string; blocks: BlockSummary[] }> {
  return cache.wrap(`netwindow:${rk(network, role)}`, LIVE_CACHE_MS.recentBlocks, async () => {
    const head = latest.number;
    const nums = Array.from({ length: RECENT - 1 }, (_, i) => head - 1 - i);
    const missing = nums.filter((n) => cache.get(`bsum:${rk(network, role)}:${n}`) === undefined);
    if (missing.length) {
      const res = await rpcBatch<RpcBlock | null>(
        network,
        missing.map((n) => ({ method: "eth_getBlockByNumber", params: [`0x${n.toString(16)}`, false] })),
        24,
        role,
      );
      missing.forEach((n, i) => {
        const r = res[i];
        if (r.ok && r.value) cache.set(`bsum:${rk(network, role)}:${n}`, summarize(r.value), SUMMARY_TTL_MS);
      });
    }
    const blocks = [latest, ...nums.map((n) => cache.get<BlockSummary>(`bsum:${rk(network, role)}:${n}`))].filter((b): b is BlockSummary => !!b);
    return { head, fetchedAt: new Date().toISOString(), blocks };
  });
}

/** An older block for the average block time. Fetched at head - SPAN, then reused while it stays within SPAN + ANCHOR_SLACK. */
async function blockTimeAnchor(network: NetworkId, role: RpcRole, head: number): Promise<{ number: number; timestamp: number } | null> {
  const key = `netanchor:${rk(network, role)}`;
  const held = cache.get<{ number: number; timestamp: number }>(key);
  if (held && head - held.number >= SPAN && head - held.number <= SPAN + ANCHOR_SLACK) return held;
  try {
    const b = await getBlock(network, head - SPAN, false, role);
    if (!b) return null;
    const anchor = { number: hexToNum(b.number), timestamp: hexToNum(b.timestamp) };
    cache.set(key, anchor, SUMMARY_TTL_MS);
    return anchor;
  } catch {
    // The average is optional: without the anchor it is reported as unavailable (null).
    return null;
  }
}
