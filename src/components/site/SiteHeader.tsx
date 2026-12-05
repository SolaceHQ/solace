import Link from "next/link";
import { TopNav, type NavLink } from "./TopNav";
import { SOLACE_GITHUB_URL, SOLACE_X_URL } from "@/config/site";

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
  { label: "Python SDK", href: "/#sdk" },
  { label: "Agents", href: "/#integrations" },
  {
    label: "Resources",
    items: [
      { label: "Documentation", href: "/docs", description: "How Solace reconstructs and what it can and cannot see." },
      { label: "Python SDK", href: "/app/sdk", description: "Create an ingestion key and send your own agent's runs." },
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

const SOCIAL = "inline-flex size-9 items-center justify-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ring";

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-3 px-4 py-8 text-[13px] text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p>Solace: AI agent intelligence and investigation.</p>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link href="/docs" className="hover:text-ink">Documentation</Link>
            <Link href="/chain" className="hover:text-ink">On-chain tools</Link>
            <Link href="/pricing" className="hover:text-ink">Pricing</Link>
            <Link href="/app" className="hover:text-ink">Workspace</Link>
            <Link href="/app/sdk" className="hover:text-ink">Python SDK</Link>
            <Link href="/privacy" className="hover:text-ink">Privacy</Link>
            <Link href="/terms" className="hover:text-ink">Terms</Link>
          </nav>
          <div className="-ml-2 flex items-center gap-1 sm:-mr-2 sm:ml-0" data-testid="footer-social">
            <a href={SOLACE_X_URL} target="_blank" rel="noopener noreferrer" aria-label="Solace on X" className={SOCIAL}>
              <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
                <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.36 5.77L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.09 14.43Z" />
              </svg>
            </a>
            <a href={SOLACE_GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label="Solace on GitHub" className={SOCIAL}>
              <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
                <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.46-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0 1 12 6.84c.85 0 1.71.12 2.51.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.64 1.03 2.76 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.6.69.49A10.16 10.16 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z" />
              </svg>
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
