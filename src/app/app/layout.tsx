import type { Metadata } from "next";
import Link from "next/link";
import { after, connection } from "next/server";
import { Plus, Settings } from "lucide-react";
import { TopNav, type NavLink } from "@/components/site/TopNav";
import { ingestEnabled } from "@/lib/ingest/keys";
import { maybeRunHousekeeping } from "@/lib/ingest/retention";

export const metadata: Metadata = { title: { default: "Workspace", template: "%s · Solace" }, robots: { index: false } };

const LINKS: NavLink[] = [
  { label: "Overview", href: "/app", match: ["/app"] },
  { label: "Investigate", href: "/app/investigate", match: ["/app/investigate", "/app/cases"] },
  { label: "Investigations", href: "/app/investigations" },
  { label: "Agents", href: "/app/agents" },
  { label: "Activity", href: "/app/activity" },
  { label: "Signals", href: "/app/signals" },
];

/** The workspace is open to every visitor: no account, no sign-in. Data is per-browser (see lib/workspace/identity). */
export default async function WorkspaceLayout({ children }: LayoutProps<"/app">) {
  // The SDK beta appears in the navigation only where ingestion is enabled (not in production). The
  // flag is read per request, not at build time (every workspace page is dynamic already).
  await connection();
  // Retention housekeeping, independent of ingest traffic: after the response is sent, at most once per
  // 10 minutes per server instance (lib/ingest/retention). Never delays or fails the page.
  after(() => maybeRunHousekeeping());
  const links = ingestEnabled() ? [...LINKS, { label: "SDK", href: "/app/sdk" }] : LINKS;
  const actions = (
    <>
      <Link href="/app/connect" className="inline-flex h-11 items-center gap-1.5 rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover">
        <Plus className="size-4" strokeWidth={2} aria-hidden /> Connect agent
      </Link>
      <Link href="/app/settings" aria-label="Settings" title="Settings" className="inline-flex size-11 items-center justify-center rounded-md border border-line-strong text-ink-2 hover:bg-surface-2 hover:text-ink">
        <Settings className="size-[18px]" strokeWidth={1.75} aria-hidden />
      </Link>
    </>
  );
  const mobileActions = (
    <>
      <Link href="/app/connect" className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md bg-accent px-4 text-[15px] font-medium text-white">
        <Plus className="size-4" strokeWidth={2} aria-hidden /> Connect agent
      </Link>
      <Link href="/app/settings" className="inline-flex h-11 items-center justify-center rounded-md border border-line-strong text-[15px] font-medium text-ink">
        Settings
      </Link>
    </>
  );

  return (
    <div className="min-h-dvh">
      <TopNav links={links} actions={actions} mobileActions={mobileActions} homeHref="/" label="Workspace" />
      <main id="main" className="mx-auto w-full max-w-[1240px] px-4 pb-16 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        {children}
      </main>
    </div>
  );
}
