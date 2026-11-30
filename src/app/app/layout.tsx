import type { Metadata } from "next";
import Link from "next/link";
import { Plus, Settings } from "lucide-react";
import { TopNav, type NavLink } from "@/components/site/TopNav";

export const metadata: Metadata = { title: { default: "Workspace", template: "%s · Solace" }, robots: { index: false } };

const LINKS: NavLink[] = [
  { label: "Overview", href: "/app", match: ["/app"] },
  { label: "Investigations", href: "/app/investigations" },
  { label: "Agents", href: "/app/agents" },
  { label: "Activity", href: "/app/activity" },
  { label: "Signals", href: "/app/signals" },
];

/** The workspace is open to every visitor: no account, no sign-in. Data is per-browser (see lib/workspace/identity). */
export default function WorkspaceLayout({ children }: LayoutProps<"/app">) {
  const actions = (
    <>
      <Link href="/app/connect" className="inline-flex h-10 items-center gap-1.5 rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover">
        <Plus className="size-4" strokeWidth={2} aria-hidden /> Connect agent
      </Link>
      <Link href="/app/settings" aria-label="Settings" title="Settings" className="inline-flex size-10 items-center justify-center rounded-md border border-line-strong text-ink-2 hover:bg-surface-2 hover:text-ink">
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
      <TopNav links={LINKS} actions={actions} mobileActions={mobileActions} homeHref="/" label="Workspace" />
      <main id="main" className="mx-auto w-full max-w-[1240px] px-4 pb-16 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        {children}
      </main>
    </div>
  );
}
