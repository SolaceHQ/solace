"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { NETWORKS, NETWORK_IDS, type NetworkId } from "@/config/chains";
import { setPrefs } from "@/lib/client/storage";
import { useNetwork } from "@/lib/client/network";
import { cx } from "@/components/ui/primitives";

/** Switches between Robinhood Chain mainnet and testnet. Persists as preference and updates the URL. */
export function NetworkSwitch({ className }: { className?: string }) {
  const network = useNetwork();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const change = (n: NetworkId) => {
    setPrefs({ network: n });
    const next = new URLSearchParams(sp.toString());
    if (n === "mainnet") next.delete("network");
    else next.set("network", n);
    // Entity pages are network-specific; return to the section root when switching.
    const root = /^\/(tx|address|block)\//.test(pathname) ? "/" : pathname;
    const qs = next.toString();
    router.push(qs ? `${root}?${qs}` : root);
  };
  return (
    <label className={cx("relative flex items-center", className)}>
      <span className="sr-only">Network</span>
      <span className={cx("pointer-events-none absolute left-3 size-2 rounded-full", network === "mainnet" ? "bg-accent-text" : "bg-warn")} aria-hidden />
      <select
        value={network}
        onChange={(e) => change(e.target.value as NetworkId)}
        className="h-10 w-full appearance-none rounded-lg border border-line-strong bg-surface pl-7 pr-8 text-sm font-medium text-ink hover:bg-surface-2 focus:border-accent focus:outline-none"
      >
        {NETWORK_IDS.map((n) => (
          <option key={n} value={n}>
            {NETWORKS[n].name}
          </option>
        ))}
      </select>
      <svg className="pointer-events-none absolute right-2.5 size-4 text-ink-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
        <path d="m6 9 6 6 6-6" />
      </svg>
    </label>
  );
}
