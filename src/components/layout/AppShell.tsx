"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { TopNav, type NavLink } from "@/components/site/TopNav";
import { SearchBox } from "./SearchBox";
import { NetworkSwitch } from "./NetworkSwitch";
import { useNetwork, withNetwork } from "@/lib/client/network";

/**
 * Shell for the on-chain tools (Robinhood Chain transaction, wallet and block reconstruction).
 * Same top navigation as the rest of Solace; the chain search and network switch sit in a tool bar
 * below it, so blockchain navigation never appears in the main navigation of the product.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const network = useNetwork();
  const [mobileSearch, setMobileSearch] = useState(false);

  // "New investigation" / "Look up" request search focus. Below md the inline search is hidden,
  // so open the search overlay instead of focusing an invisible input.
  useEffect(() => {
    const onFocusReq = () => {
      if (window.matchMedia("(max-width: 767px)").matches) setMobileSearch(true);
    };
    window.addEventListener("solace:focus-search", onFocusReq);
    return () => window.removeEventListener("solace:focus-search", onFocusReq);
  }, []);

  useEffect(() => {
    if (!mobileSearch) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMobileSearch(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileSearch]);

  const n = (p: string) => withNetwork(p, network);
  const links: NavLink[] = [
    { label: "Overview", href: n("/chain"), match: ["/chain"] },
    { label: "Transactions", href: n("/chain/transactions"), match: ["/chain/transactions", "/tx"] },
    { label: "Wallets", href: n("/chain/wallets"), match: ["/chain/wallets", "/address"] },
    { label: "Blocks", href: n("/chain/blocks"), match: ["/chain/blocks", "/block"] },
    { label: "Saved", href: n("/chain/saved"), match: ["/chain/saved"] },
    {
      label: "More",
      items: [
        { label: "Data sources", href: n("/chain/integrations") },
        { label: "Settings", href: n("/chain/settings") },
        { label: "Roadmap", href: n("/chain/roadmap") },
        { label: "Docs & methodology", href: n("/docs") },
      ],
    },
  ];
  const actions = (
    <Link href="/app" className="inline-flex h-10 items-center rounded-md border border-line-strong px-4 text-[14px] font-medium text-ink hover:bg-surface-2">
      Agent workspace
    </Link>
  );

  return (
    <div className="min-h-dvh">
      <TopNav links={links} actions={actions} mobileActions={actions} label="On-chain tools" />
      <div className="border-b border-line bg-surface-2">
        <div className="mx-auto flex max-w-[1240px] items-center gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          <span className="hidden shrink-0 text-[12.5px] font-medium text-ink-2 sm:inline">On-chain tools · Robinhood Chain</span>
          <div className="hidden max-w-xl flex-1 md:block">
            <SearchBox hotkey />
          </div>
          <div className="ml-auto flex items-center gap-2" data-testid="chain-toolbar">
            {network !== "mainnet" && (
              <span className="hidden h-7 items-center rounded-md bg-warn-soft px-2 text-[12px] font-medium text-warn sm:inline-flex">Testnet</span>
            )}
            <button
              className="inline-flex size-10 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-2 hover:bg-surface md:hidden"
              onClick={() => setMobileSearch(true)}
              aria-label="Search"
            >
              <Search className="size-5" strokeWidth={1.75} />
            </button>
            <NetworkSwitch className="w-44" />
          </div>
        </div>
      </div>

      <main id="main" className="mx-auto w-full max-w-[1240px] px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        {children}
      </main>

      {mobileSearch && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Search">
          <div className="absolute inset-0 bg-black/25" onClick={() => setMobileSearch(false)} />
          <div className="animate-in absolute inset-x-0 top-0 bg-surface p-4 shadow-sm">
            <div className="flex items-center gap-2">
              <SearchBox autoFocus onDone={() => setMobileSearch(false)} />
              <button className="h-11 shrink-0 rounded-lg px-3 text-sm text-ink-2 hover:bg-surface-2" onClick={() => setMobileSearch(false)}>
                Cancel
              </button>
            </div>
            <p className="mt-3 text-[12px] text-ink-3">Paste a transaction hash, wallet or contract address, or a block number.</p>
          </div>
        </div>
      )}
    </div>
  );
}
