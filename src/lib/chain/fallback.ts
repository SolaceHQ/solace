import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { DataSourceError, isDataSourceError, type DataErrorCode } from "./errors";
import { fallbackRpcUrl, rpc, rpcHost, type RpcRole } from "./rpc";
import { cache } from "@/lib/server/cache";
import { remainingMs } from "@/lib/server/requestContext";

/** Where a live read was actually served from. Returned with the data, never inferred later. */
export interface RpcSource {
  rpcHost: string;
  role: RpcRole;
  /** Why the primary was not used (its error code), or null when the primary served the data. */
  fallbackReason: DataErrorCode | null;
}

/** Primary failures that another endpoint could plausibly answer. Not: bad input, not-found, request caps, Solace's own capacity. */
const FALLBACK_ON = new Set<DataErrorCode>(["UPSTREAM_ERROR", "TIMEOUT", "RATE_LIMITED"]);

/** Minimum time left on the request's deadline to start a fallback attempt (chain-id check plus at least one read). */
export const MIN_FALLBACK_MS = 1_000;

/** A fallback must prove it serves the expected chain before any of its data is used. */
async function verifyFallbackChain(network: NetworkId): Promise<void> {
  const ok = await cache.wrap(`fallback-chain:${network}:${rpcHost(network, "fallback")}`, 10 * 60_000, async () => {
    const id = await rpc<string>(network, "eth_chainId", [], "fallback");
    return Number.parseInt(id, 16) === NETWORKS[network].chainId;
  });
  if (!ok) {
    console.warn(`[rpc] ${network}: fallback RPC reports a different chain id; not used`);
    throw new DataSourceError("UNAVAILABLE", "The configured fallback RPC is not serving this chain, so it was not used.", "rpc", 503);
  }
}

/**
 * Run a read against the primary RPC; if it fails transiently and an operator-configured
 * fallback exists, run the same read against the fallback (after a chain-id check).
 * The whole result comes from one source, and that source is returned with it.
 * If every source fails, the primary's error is surfaced (with a note that the fallback
 * failed too). Nothing is substituted, and the primary is tried again on the next call.
 */
export async function withRpcFallback<T>(network: NetworkId, run: (role: RpcRole) => Promise<T>): Promise<{ value: T; source: RpcSource }> {
  try {
    return { value: await run("primary"), source: { rpcHost: rpcHost(network), role: "primary", fallbackReason: null } };
  } catch (primary) {
    if (!isDataSourceError(primary) || !FALLBACK_ON.has(primary.code) || !fallbackRpcUrl(network)) throw primary;
    // The fallback shares the request's deadline; with too little left for a chain check and a read, it is not started.
    if (remainingMs() < MIN_FALLBACK_MS) {
      console.warn(`[rpc] ${network}: primary failed (${primary.code}); no time left before the deadline to try the fallback`);
      throw primary;
    }
    try {
      await verifyFallbackChain(network);
      const value = await run("fallback");
      console.warn(`[rpc] ${network}: primary failed (${primary.code}); served by fallback`);
      return { value, source: { rpcHost: rpcHost(network, "fallback"), role: "fallback", fallbackReason: primary.code } };
    } catch (fb) {
      if (!isDataSourceError(fb)) throw fb;
      console.warn(`[rpc] ${network}: primary failed (${primary.code}); fallback failed (${fb.code})`);
      throw new DataSourceError(primary.code, `${primary.message} The configured fallback RPC also failed.`, primary.source, primary.status);
    }
  }
}
