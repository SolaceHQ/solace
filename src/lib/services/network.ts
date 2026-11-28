import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { rpcBatch, rpcHost } from "@/lib/chain/rpc";
import { hexToNum, type RpcBlock } from "@/lib/chain/reads";
import { cache } from "@/lib/server/cache";
import { DataSourceError } from "@/lib/chain/errors";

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
  sampleSpan: number;
  rpcLatencyMs: number;
  recentBlocks: { number: number; timestamp: number; txCount: number; gasUsed: string }[];
  rpcHost: string;
  fetchedAt: string;
}

const RECENT = 24;
const SPAN = 10_000;

export async function networkStatus(network: NetworkId): Promise<NetworkStatus> {
  return cache.wrap(`netstatus:${network}`, 3_000, async () => {
    const t0 = Date.now();
    const base = await rpcBatch<string | RpcBlock>(network, [
      { method: "eth_chainId", params: [] },
      { method: "eth_gasPrice", params: [] },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
    ]);
    const latency = Date.now() - t0;
    const latest = base[2].ok ? (base[2].value as RpcBlock) : null;
    if (!latest) throw new DataSourceError("UPSTREAM_ERROR", "Could not read the latest block.", "rpc");
    const head = hexToNum(latest.number);
    const nums = Array.from({ length: RECENT - 1 }, (_, i) => head - 1 - i).concat(head - SPAN);
    const more = await rpcBatch<RpcBlock | null>(
      network,
      nums.map((n) => ({ method: "eth_getBlockByNumber", params: [`0x${n.toString(16)}`, false] })),
      24,
    );
    const blocks = [latest, ...more.slice(0, RECENT - 1).map((r) => (r.ok ? r.value : null))].filter(
      (b): b is RpcBlock => !!b,
    );
    const old = more[more.length - 1];
    const oldTs = old.ok && old.value ? hexToNum(old.value.timestamp) : null;
    const reported = base[0].ok ? hexToNum(base[0].value as string) : null;
    return {
      schema: "solace.network.v1",
      network,
      expectedChainId: NETWORKS[network].chainId,
      reportedChainId: reported,
      chainIdVerified: reported === NETWORKS[network].chainId,
      head,
      headTimestamp: hexToNum(latest.timestamp),
      gasPriceWei: base[1].ok ? BigInt(base[1].value as string).toString() : null,
      avgBlockTimeMs: oldTs !== null ? Math.round(((hexToNum(latest.timestamp) - oldTs) * 1000) / SPAN) : null,
      sampleSpan: SPAN,
      rpcLatencyMs: latency,
      recentBlocks: blocks.map((b) => ({
        number: hexToNum(b.number),
        timestamp: hexToNum(b.timestamp),
        txCount: (b.transactions as unknown[]).length,
        gasUsed: BigInt(b.gasUsed).toString(),
      })),
      rpcHost: rpcHost(network),
      fetchedAt: new Date().toISOString(),
    };
  });
}
