import type { Metadata } from "next";
import Link from "next/link";
import { AgentStatusBadge, buttonClass, Card, When, WsHeader } from "@/components/workspace/ui";
import { deleteWorkspaceAction } from "@/lib/workspace/actions";
import { currentWorkspace, WORKSPACE_DAYS } from "@/lib/workspace/identity";
import { listAgents } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const ws = await currentWorkspace();
  const agents = ws ? await listAgents(ws.id) : [];
  return (
    <>
      <WsHeader title="Settings" />
      <div className="grid max-w-3xl gap-6">
        <Card title="This workspace">
          <p className="text-[14px] text-ink-2">
            Solace has no accounts. Your agent connections and investigations live in an anonymous workspace tied to this browser by a cookie. It is
            not shared with other browsers or devices and cannot be recovered if the cookie is cleared. Workspaces unused for {WORKSPACE_DAYS} days are
            deleted automatically.
          </p>
          {ws ? (
            <dl className="mt-4 grid gap-3 text-[14px] sm:grid-cols-2">
              <div><dt className="text-ink-3">Created</dt><dd className="text-ink"><When at={ws.createdAt} /></dd></div>
              <div><dt className="text-ink-3">Deleted if unused after</dt><dd className="text-ink"><When at={ws.expiresAt} /></dd></div>
            </dl>
          ) : (
            <p className="mt-3 text-[14px] text-ink-3">Nothing is stored for this browser yet. A workspace is created when you connect an agent.</p>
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
        {ws && (
          <Card title="Delete this workspace">
            <p className="text-[13.5px] text-ink-2">
              Permanently deletes every agent connection (including the encrypted API keys), investigation and activity entry in this workspace. Use it
              when you are done on a shared computer. To fully revoke access, also delete the key in OpenHands Cloud.
            </p>
            <form action={deleteWorkspaceAction} className="mt-3">
              <button type="submit" className={buttonClass.danger}>Delete this workspace</button>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
