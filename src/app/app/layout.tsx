import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Plus, Settings } from "lucide-react";
import { TopNav, type NavLink } from "@/components/site/TopNav";
import { logoutAction } from "@/lib/auth/actions";
import { requireUser, safeNext } from "@/lib/auth/session";
import { onboardingStep } from "@/lib/workspace/service";

export const metadata: Metadata = { title: { default: "Workspace", template: "%s · Solace" }, robots: { index: false } };

const LINKS: NavLink[] = [
  { label: "Overview", href: "/app", match: ["/app"] },
  { label: "Investigations", href: "/app/investigations" },
  { label: "Agents", href: "/app/agents" },
  { label: "Activity", href: "/app/activity" },
  { label: "Signals", href: "/app/signals" },
];

export default async function WorkspaceLayout({ children }: LayoutProps<"/app">) {
  const path = safeNext((await headers()).get("x-solace-path"), "/app");
  const user = await requireUser(path);
  if ((await onboardingStep(user.id)) !== "done") redirect("/onboarding");

  const signOut = (
    <form action={logoutAction}>
      <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-md px-3 text-[14px] font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
        Sign out
      </button>
    </form>
  );
  const actions = (
    <>
      <Link href="/app/connect" className="inline-flex h-10 items-center gap-1.5 rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover">
        <Plus className="size-4" strokeWidth={2} aria-hidden /> Connect agent
      </Link>
      <Link href="/app/settings" aria-label="Settings" title="Settings" className="inline-flex size-10 items-center justify-center rounded-md border border-line-strong text-ink-2 hover:bg-surface-2 hover:text-ink">
        <Settings className="size-[18px]" strokeWidth={1.75} aria-hidden />
      </Link>
      {signOut}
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
      {signOut}
      <p className="mt-2 truncate text-center text-[12.5px] text-ink-3">Signed in as {user.email}</p>
    </>
  );

  return (
    <div className="min-h-dvh">
      <TopNav links={LINKS} actions={actions} mobileActions={mobileActions} homeHref="/app" label="Workspace" />
      <main id="main" className="mx-auto w-full max-w-[1240px] px-4 pb-16 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        {children}
      </main>
    </div>
  );
}
