import Link from "next/link";
import { TopNav, type NavLink } from "./TopNav";

const LINKS: NavLink[] = [
  {
    label: "Product",
    items: [
      { label: "Execution tracing", href: "/#capabilities", description: "Reconstruct agent activity end to end." },
      { label: "Anomaly detection", href: "/#capabilities", description: "Spot failures, retries and unusual behaviour." },
      { label: "Tool & action analysis", href: "/#capabilities", description: "Understand which tools ran, with what, and how they ended." },
      { label: "Evidence-backed reports", href: "/#capabilities", description: "Findings tied to the events that support them." },
    ],
  },
  { label: "Agents", href: "/#integrations" },
  {
    label: "Resources",
    items: [
      { label: "Documentation", href: "/docs", description: "How Solace reconstructs and what it can and cannot see." },
      { label: "On-chain tools", href: "/chain", description: "Transaction, wallet and block reconstruction for Robinhood Chain." },
    ],
  },
  { label: "Pricing", href: "/pricing" },
];

/** Public website header. There are no accounts: the workspace is one click away for everyone. */
export function SiteHeader() {
  const actions = (
    <Link href="/app" className="inline-flex h-11 items-center justify-center rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover">
      Open workspace
    </Link>
  );
  return (
    <TopNav links={LINKS} actions={actions} mobileActions={actions}>
      {/* Mobile: the primary action stays visible next to the menu. */}
      <div className="ml-auto flex items-center lg:hidden">
        <Link href="/app" className="tap inline-flex h-9 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-white">
          Open workspace
        </Link>
      </div>
    </TopNav>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-3 px-4 py-8 text-[13px] text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p>Solace: AI agent intelligence and investigation.</p>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/docs" className="hover:text-ink">Documentation</Link>
          <Link href="/chain" className="hover:text-ink">On-chain tools</Link>
          <Link href="/pricing" className="hover:text-ink">Pricing</Link>
          <Link href="/app" className="hover:text-ink">Workspace</Link>
        </nav>
      </div>
    </footer>
  );
}
