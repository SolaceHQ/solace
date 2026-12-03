import type { Metadata } from "next";
import Link from "next/link";
import { AgentStatusBadge, buttonClass, Card, FormNotice, When, WsHeader } from "@/components/workspace/ui";
import { RecoveryCodeForm, TransferLinkForm } from "@/components/workspace/RecoveryForms";
import { deleteWorkspaceAction } from "@/lib/workspace/actions";
import { detachBrowserAction, revokeBrowserAction, revokeOtherBrowsersAction } from "@/lib/workspace/recoveryActions";
import { currentWorkspace, WORKSPACE_DAYS } from "@/lib/workspace/identity";
import { listAgents } from "@/lib/workspace/service";
import { listBrowsers, recoveryCodeCreatedAt } from "@/lib/workspace/sessions";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/app/settings">) {
  const sp = await searchParams;
  const ws = await currentWorkspace();
  const [agents, browsers, codeAt] = ws ? await Promise.all([listAgents(ws.id), listBrowsers(ws.id, ws.sessionId), recoveryCodeCreatedAt(ws.id)]) : [[], [], null];
  const others = browsers.filter((b) => !b.current);
  return (
    <>
      <WsHeader title="Settings" />
      <div className="grid max-w-3xl gap-6">
        <Card title="This workspace">
          <p className="text-[14px] text-ink-2">
            Solace has no accounts. Your agent connections and investigations live in an anonymous workspace tied to this browser by a cookie. To use
            it in another browser, or to keep a way back in if this browser&apos;s cookies are cleared, create a transfer link or a recovery code below.
            Workspaces none of whose browsers has visited for {WORKSPACE_DAYS} days are deleted automatically.
          </p>
          {ws ? (
            <dl className="mt-4 grid gap-3 text-[14px] sm:grid-cols-2">
              <div><dt className="text-ink-3">Created</dt><dd className="text-ink"><When at={ws.createdAt} /></dd></div>
              <div><dt className="text-ink-3">Deleted if unused after</dt><dd className="text-ink"><When at={ws.expiresAt} /></dd></div>
            </dl>
          ) : (
            <p className="mt-3 text-[14px] text-ink-3">
              Nothing is stored for this browser yet. A workspace is created when you connect an agent. Using Solace in another browser?{" "}
              <Link href="/app/recover" className="tap inline-block whitespace-nowrap font-medium text-accent-text hover:underline">Attach this browser</Link>.
            </p>
          )}
        </Card>
        {ws && (
          <Card title="Browsers and recovery" id="browsers">
            {sp.browsers === "revoked" && <div className="mb-3"><FormNotice>Access was revoked. Those browsers no longer open this workspace.</FormNotice></div>}
            <ul className="-my-2 divide-y divide-line" data-testid="browsers">
              {browsers.map((b) => (
                <li key={b.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="browser-row">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-ink">
                      {b.label}
                      {b.current && <span className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-[12px] font-medium text-accent-text">This browser</span>}
                    </p>
                    <p className="text-[12.5px] text-ink-3">
                      {b.via === "transfer" ? "Attached with a transfer link" : b.via === "recovery" ? "Attached with a recovery code" : "Created the workspace"} · <When at={b.createdAt} /> · last seen <When at={b.lastSeenAt} />
                    </p>
                  </div>
                  {!b.current && (
                    <form action={revokeBrowserAction}>
                      <input type="hidden" name="sessionId" value={b.id} />
                      <button type="submit" className={buttonClass.secondary}>Revoke</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
            {others.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                <form action={revokeOtherBrowsersAction}><button type="submit" className={buttonClass.secondary}>Revoke all other browsers</button></form>
                <form action={detachBrowserAction}><button type="submit" className={buttonClass.secondary}>Detach this browser</button></form>
              </div>
            )}
            <div className="mt-5 grid gap-5 border-t border-line pt-4 sm:grid-cols-2">
              <div>
                <h3 className="text-[14px] font-semibold text-ink">Move to another browser</h3>
                <p className="mt-1 mb-3 text-[13px] text-ink-2">A link that attaches one other browser. It works once, within 15 minutes.</p>
                <TransferLinkForm />
              </div>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">Recovery code</h3>
                <p className="mt-1 mb-3 text-[13px] text-ink-2" data-testid="recovery-status">
                  {codeAt ? <>A code created <When at={codeAt} /> is active. Replacing it makes it stop working.</> : "Optional backup for when this browser's cookies are lost. Shown once, works once."}
                </p>
                <RecoveryCodeForm hasCode={!!codeAt} />
              </div>
            </div>
            <p className="mt-4 text-[12.5px] text-ink-3">
              Whoever holds a valid link or code gets this workspace. Attaching a browser is always recorded in Activity. If a link or code may have
              leaked, create a new one (the old one stops working) and revoke any browser you do not recognise.
            </p>
          </Card>
        )}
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
              Permanently deletes every agent connection (including the encrypted API keys), investigation and activity entry in this workspace, for
              every attached browser. Use it when you are done on a shared computer. To fully revoke access, also delete the key in OpenHands Cloud.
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
