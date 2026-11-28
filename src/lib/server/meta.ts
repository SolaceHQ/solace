import { DEFAULT_NETWORK, isNetworkId, NETWORKS } from "@/config/chains";

/** Network for server metadata: explicit parameter or canonical mainnet (matches resolveNetwork for entity routes). */
export function metaNetwork(sp: Record<string, string | string[] | undefined>) {
  const v = sp.network;
  const n = typeof v === "string" && isNetworkId(v) ? v : DEFAULT_NETWORK;
  return NETWORKS[n];
}
