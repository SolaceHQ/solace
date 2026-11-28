"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Menu as MenuIcon, Search, X } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { MOBILE_NAV, PRIMARY_NAV, SECONDARY_NAV } from "@/config/navigation";
import { SearchBox } from "./SearchBox";
import { NetworkSwitch } from "./NetworkSwitch";
import { cx } from "@/components/ui/primitives";
import { useNetwork, withNetwork } from "@/lib/client/network";

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  if (href === "/transactions") return pathname.startsWith("/transactions") || pathname.startsWith("/tx/");
  if (href === "/wallets") return pathname.startsWith("/wallets") || pathname.startsWith("/address/");
  if (href === "/blocks") return pathname.startsWith("/blocks") || pathname.startsWith("/block/");
  return pathname.startsWith(href);
}

function NavItem({ href, label, icon: Icon, onClick }: { href: string; label: string; icon: typeof PRIMARY_NAV[number]["icon"]; onClick?: () => void }) {
  const pathname = usePathname();
  const network = useNetwork();
  const active = isActive(pathname, href);
  return (
    <Link
      href={withNetwork(href, network)}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cx(
        "flex h-9 items-center gap-3 rounded-lg px-3 text-sm transition-colors",
        active ? "bg-accent-soft font-medium text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
      )}
    >
      <Icon className={cx("size-[18px]", active ? "text-accent-text" : "text-ink-3")} strokeWidth={1.75} aria-hidden />
      {label}
    </Link>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <nav aria-label="Primary" className="space-y-0.5">
        {PRIMARY_NAV.map((n) => (
          <NavItem key={n.href} {...n} onClick={onNavigate} />
        ))}
      </nav>
      <div className="mt-6 border-t border-line pt-4">
        <p className="px-3 text-[12px] font-medium text-ink-3">Network</p>
        <NetworkSwitch className="mt-2" />
      </div>
      <nav aria-label="Secondary" className="mt-auto space-y-0.5 pt-6">
        {SECONDARY_NAV.map((n) => (
          <NavItem key={n.href} {...n} onClick={onNavigate} />
        ))}
      </nav>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const network = useNetwork();
  const [drawer, setDrawer] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(false);

  // "New investigation" / "Look up" buttons request search focus. Below md the header search box is hidden,
  // so open the mobile search overlay instead of focusing an invisible input.
  useEffect(() => {
    const onFocusReq = () => {
      if (window.matchMedia("(max-width: 767px)").matches) setMobileSearch(true);
    };
    window.addEventListener("solace:focus-search", onFocusReq);
    return () => window.removeEventListener("solace:focus-search", onFocusReq);
  }, []);

  useEffect(() => {
    if (!drawer && !mobileSearch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawer(false);
        setMobileSearch(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [drawer, mobileSearch]);

  const all = [...PRIMARY_NAV, ...SECONDARY_NAV];
  const mobileItems = MOBILE_NAV.map((h) => all.find((n) => n.href === h)!);

  return (
    <div className="min-h-dvh lg:pl-60">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-surface px-3 pb-4 lg:flex">
        <div className="flex h-16 items-center px-3">
          <Link href={withNetwork("/", network)} aria-label="Solace home">
            <Logo />
          </Link>
        </div>
        <SidebarContent />
      </aside>

      {/* Top bar */}
      <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur-sm">
        <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
          <Link href={withNetwork("/", network)} className="lg:hidden" aria-label="Solace home">
            <Logo />
          </Link>
          <div className="hidden max-w-xl flex-1 md:block">
            <SearchBox hotkey />
          </div>
          <div className="ml-auto flex items-center gap-2">
            {network !== "mainnet" && (
              <span className="hidden h-7 items-center rounded-md bg-warn-soft px-2 text-[12px] font-medium text-warn sm:inline-flex">Testnet</span>
            )}
            <button
              className="inline-flex size-10 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-2 md:hidden"
              onClick={() => setMobileSearch(true)}
              aria-label="Search"
            >
              <Search className="size-5" strokeWidth={1.75} />
            </button>
            <button
              className="inline-flex size-10 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-2 lg:hidden"
              onClick={() => setDrawer(true)}
              aria-label="Open menu"
              aria-expanded={drawer}
            >
              <MenuIcon className="size-5" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </header>

      <main id="main" className="pb-mobile-nav mx-auto w-full max-w-[1400px] px-4 pt-6 sm:px-6 lg:px-8">
        {children}
      </main>

      {/* Mobile bottom navigation */}
      <nav aria-label="Primary mobile" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        <ul className="grid grid-cols-4">
          {mobileItems.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <li key={href}>
                <Link
                  href={withNetwork(href, network)}
                  aria-current={active ? "page" : undefined}
                  className={cx(
                    "flex h-[var(--mobile-nav-h)] flex-col items-center justify-center gap-1 text-[11px] [@media(max-height:480px)]:flex-row [@media(max-height:480px)]:gap-0.5",
                    active ? "font-medium text-accent-text" : "text-ink-3",
                  )}
                >
                  <span className={cx("flex h-7 w-12 items-center justify-center rounded-full", active && "bg-accent-soft")}>
                    <Icon className="size-[19px]" strokeWidth={1.75} aria-hidden />
                  </span>
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/25" onClick={() => setDrawer(false)} />
          <div className="animate-in absolute inset-y-0 right-0 flex w-[min(320px,88vw)] flex-col bg-surface px-3 pb-6">
            <div className="flex h-16 items-center justify-between px-3">
              <Logo />
              <button className="inline-flex size-10 items-center justify-center rounded-lg hover:bg-surface-2" onClick={() => setDrawer(false)} aria-label="Close menu">
                <X className="size-5" strokeWidth={1.75} />
              </button>
            </div>
            <SidebarContent onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      {/* Mobile search overlay */}
      {mobileSearch && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Search">
          <div className="absolute inset-0 bg-black/25" onClick={() => setMobileSearch(false)} />
          <div className="animate-in absolute inset-x-0 top-0 bg-surface p-4 shadow-sm">
            <div className="flex items-center gap-2">
              <SearchBox autoFocus onDone={() => setMobileSearch(false)} />
              <button className="h-10 shrink-0 rounded-lg px-3 text-sm text-ink-2 hover:bg-surface-2" onClick={() => setMobileSearch(false)}>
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
