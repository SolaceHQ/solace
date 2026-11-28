import { handle } from "@/lib/server/api";
import { NETWORKS } from "@/config/chains";
import { rpc, rpcHost } from "@/lib/chain/rpc";
import { explorerHealth } from "@/lib/services/explorer";

/** Live integration checks. Each source is probed; nothing is assumed healthy. */
export async function GET(req: Request) {
  return handle(req, { cost: 1, maxUpstreamCalls: 2 }, async (network) => {
    const t0 = Date.now();
    let rpcOk = false;
    let chainId: number | null = null;
    let rpcError: string | null = null;
    try {
      chainId = Number.parseInt(await rpc<string>(network, "eth_chainId"), 16);
      rpcOk = chainId === NETWORKS[network].chainId;
      if (!rpcOk) rpcError = `Unexpected chain ID ${chainId}`;
    } catch (e) {
      rpcError = e instanceof Error ? e.message : "RPC unreachable";
    }
    const latency = Date.now() - t0;
    const explorer = await explorerHealth(network);
    return {
      network,
      checkedAt: new Date().toISOString(),
      rpc: { ok: rpcOk, host: rpcHost(network), chainId, latencyMs: latency, error: rpcError },
      explorer: { ok: explorer.ok, host: new URL(NETWORKS[network].explorerApiUrl).host, error: explorer.reason },
    };
  });
}
