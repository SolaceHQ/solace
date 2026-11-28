"use client";
import { useSearchParams } from "next/navigation";
import { DEFAULT_NETWORK, isNetworkId, type NetworkId } from "@/config/chains";
import { usePrefs } from "./storage";

/**
 * Effective network: an explicit ?network= in the URL wins (so shared links are
 * exact), otherwise the user's saved preference.
 */
export function useNetwork(): NetworkId {
  const sp = useSearchParams();
  const prefs = usePrefs();
  const q = sp.get("network");
  if (isNetworkId(q)) return q;
  return isNetworkId(prefs.network) ? prefs.network : DEFAULT_NETWORK;
}

export function withNetwork(path: string, network: NetworkId): string {
  if (network === DEFAULT_NETWORK) return path;
  return `${path}${path.includes("?") ? "&" : "?"}network=${network}`;
}

export const hrefTx = (h: string, n: NetworkId) => withNetwork(`/tx/${h}`, n);
export const hrefAddress = (a: string, n: NetworkId) => withNetwork(`/address/${a}`, n);
export const hrefBlock = (b: number | string, n: NetworkId) => withNetwork(`/block/${b}`, n);
