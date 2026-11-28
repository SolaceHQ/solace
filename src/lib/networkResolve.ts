import { DEFAULT_NETWORK, isNetworkId, type NetworkId } from "@/config/chains";

const ENTITY_ROUTE = /^\/(tx|address|block)\//;

/**
 * Deterministic network resolution.
 * 1. An explicit ?network= in the URL always wins.
 * 2. Entity permalinks (/tx, /address, /block) without the parameter mean mainnet,
 *    so a shared link resolves the same for every recipient regardless of their preference.
 * 3. Section pages without the parameter follow the viewer's saved preference.
 */
export function resolveNetwork(pathname: string, param: string | null, preference: string | null | undefined): NetworkId {
  if (isNetworkId(param)) return param;
  if (ENTITY_ROUTE.test(pathname)) return DEFAULT_NETWORK;
  return isNetworkId(preference) ? preference : DEFAULT_NETWORK;
}

/** Every generated link carries an explicit network so copied URLs are unambiguous. */
export function withNetwork(path: string, network: NetworkId): string {
  const [base, query = ""] = path.split("?");
  const qs = new URLSearchParams(query);
  qs.set("network", network);
  return `${base}?${qs.toString()}`;
}
