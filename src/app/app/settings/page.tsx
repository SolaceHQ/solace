import type { Metadata } from "next";
import Link from "next/link";
import { AgentStatusBadge, buttonClass, Card, When, WsHeader } from "@/components/workspace/ui";
import { logoutAction, logoutEverywhereAction } from "@/lib/auth/actions";
import { requireUser } from "@/lib/auth/session";
import { listAgents } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await requireUser("/app/settings");
  const agents = await listAgents(user.id);
  return (
    <>
      <WsHeader title="Settings" />
      <div className="grid max-w-3xl gap-6">
        <Card title="Account">
          <dl className="grid gap-3 text-[14px] sm:grid-cols-2">
            <div><dt className="text-ink-3">Email</dt><dd className="break-words text-ink">{user.email}</dd></div>
            <div><dt className="text-ink-3">Name</dt><dd className="text-ink">{user.name ?? "Not set"}</dd></div>
            <div><dt className="text-ink-3">Sign-in methods</dt><dd className="text-ink">{[user.hasPassword && "Password", user.google && "Google"].filter(Boolean).join(", ") || "None"}</dd></div>
            <div><dt className="text-ink-3">Created</dt><dd className="text-ink"><When at={user.createdAt} /></dd></div>
          </dl>
          {user.hasPassword && (
            <p className="mt-4 text-[13.5px] text-ink-2">
              To change your password, use <Link href="/forgot-password" className="font-medium text-accent-text hover:underline">password reset</Link>.
            </p>
          )}
        </Card>
        <Card title="Agent connections">
          {agents.length === 0 ? (
            <p className="text-[14px] text-ink-2">No connections. <Link href="/app/connect" className="font-medium text-accent-text hover:underline">Connect an agent</Link></p>
          ) : (
            <ul className="-my-2 divide-y divide-line">
              {agents.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-3">
                  <Link href={`/app/agents/${a.id}`} className="min-w-0 truncate text-[14px] font-medium text-ink hover:text-accent-text">{a.name}</Link>
                  <AgentStatusBadge status={a.status} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[12.5px] text-ink-3">Open a connection to verify it again or remove it and its stored key.</p>
        </Card>
        <Card title="Sessions">
          <div className="flex flex-wrap gap-2">
            <form action={logoutAction}><button type="submit" className={buttonClass.secondary}>Sign out</button></form>
            <form action={logoutEverywhereAction}><button type="submit" className={buttonClass.danger}>Sign out everywhere</button></form>
          </div>
        </Card>
      </div>
    </>
  );
}
