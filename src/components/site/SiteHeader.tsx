import Link from "next/link";
import { TopNav, type NavLink } from "./TopNav";
import { currentUserSafe } from "@/lib/auth/safe";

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

const btn = "inline-flex h-10 items-center justify-center rounded-md px-4 text-[14px] font-medium";

/** Public website header. Signed-in visitors get a direct way back to their workspace. */
export async function SiteHeader() {
  const signedIn = !!(await currentUserSafe()); // no database configured: nobody is signed in
  const actions = signedIn ? (
    <Link href="/app" className={`${btn} bg-accent text-white hover:bg-accent-hover`}>
      Open workspace
    </Link>
  ) : (
    <>
      <Link href="/login" className={`${btn} border border-line-strong text-ink hover:bg-surface-2`}>
        Log in
      </Link>
      <Link href="/signup" className={`${btn} bg-accent text-white hover:bg-accent-hover`}>
        Get started
      </Link>
    </>
  );
  return (
    <TopNav links={LINKS} actions={actions} mobileActions={actions}>
      {/* Mobile: the two primary actions stay visible next to the menu, as in the approved design. */}
      <div className="ml-auto flex items-center gap-2 lg:hidden">
        {signedIn ? (
          <Link href="/app" className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-white">
            Workspace
          </Link>
        ) : (
          <>
            <Link href="/login" className="inline-flex h-9 items-center rounded-md border border-line-strong px-3 text-[13px] font-medium text-ink">
              Log in
            </Link>
            <Link href="/signup" className="hidden h-9 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-white min-[400px]:inline-flex">
              Get started
            </Link>
          </>
        )}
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
          <Link href="/login" className="hover:text-ink">Log in</Link>
        </nav>
      </div>
    </footer>
  );
}
