"use client";
import { usePathname, useSearchParams } from "next/navigation";
import type { NetworkId } from "@/config/chains";
import { usePrefs } from "./storage";
import { resolveNetwork, withNetwork } from "@/lib/networkResolve";

export { withNetwork };

/** Effective network for the current page. See resolveNetwork for the rules. */
export function useNetwork(): NetworkId {
  const sp = useSearchParams();
  const pathname = usePathname();
  const prefs = usePrefs();
  return resolveNetwork(pathname, sp.get("network"), prefs.network);
}

export const hrefTx = (h: string, n: NetworkId) => withNetwork(`/tx/${h}`, n);
export const hrefAddress = (a: string, n: NetworkId) => withNetwork(`/address/${a}`, n);
export const hrefBlock = (b: number | string, n: NetworkId) => withNetwork(`/block/${b}`, n);
