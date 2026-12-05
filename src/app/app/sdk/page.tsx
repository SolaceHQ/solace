import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { Card, Empty, FormError, FormNotice, When, WsHeader, buttonClass } from "@/components/workspace/ui";
import { PendingButton } from "@/components/workspace/forms";
import { CreateKeyForm, JoinSdkForm, KeyRotation, RotateKeyForm } from "@/components/workspace/SdkKeyForms";
import { currentWorkspace, WORKSPACE_DAYS } from "@/lib/workspace/identity";
import { listKeys, type IngestKey } from "@/lib/ingest/keys";
import { ingestEnabled, selfServeOpen, workspaceAdmitted } from "@/lib/ingest/admission";
import { buildPendingRuns, listRuns, type RunSummary } from "@/lib/ingest/runs";
import { investigateRunAction, revokeKeyAction, startWorkspaceAction } from "@/lib/ingest/actions";
import { ingestLimits } from "@/lib/ingest/limits";
import { SDK_INSTALL_COMMAND, TUTORIAL_URL } from "@/lib/ingest/sdkRelease";
import { turnstileSiteKey } from "@/lib/security/turnstile";

export const metadata: Metadata = { title: "Python SDK" };

const STATE: Record<RunSummary["state"], { text: string; tone: string }> = {
  ended: { text: "Ended", tone: "text-ink-2" },
  "in-progress": { text: "In progress", tone: "text-info" },
  "no-end-received": { text: "No end received", tone: "text-warn" },
};

function Beta({ open }: { open: boolean }) {
  return <span className="ml-2 rounded border border-line-strong px-1.5 py-0.5 align-middle text-[11.5px] font-medium uppercase tracking-wide text-ink-3">{open ? "Experimental · public beta" : "Experimental · invite-only"}</span>;
}

function KeyRow({ k }: { k: IngestKey }) {
  const dropped = k.lastDelivery ? Object.entries(k.lastDelivery.dropped).filter(([, n]) => n > 0) : [];
  return (
    <li className="py-3" data-testid="ingest-key">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-medium text-ink">{k.label} <span className="font-mono text-[12.5px] text-ink-3">{k.prefix}…</span></p>
          <p className="text-[12.5px] text-ink-3">
            {k.revokedAt ? <>Revoked <When at={k.revokedAt} /></> : <>Created <When at={k.createdAt} /> · {k.lastUsedAt ? <>last used <When at={k.lastUsedAt} /></> : "never used"}</>}
          </p>
          <p className="mt-1 text-[12.5px] text-ink-2" data-testid="key-counters">
            {k.acceptedEvents.toLocaleString("en-US")} accepted · {k.duplicateEvents.toLocaleString("en-US")} duplicates · {k.rejectedEvents.toLocaleString("en-US")} rejected
            {k.lastRejection && <span className="text-warn"> · last rejection {k.lastRejection}</span>}
          </p>
          {k.lastDelivery && (
            <p className="text-[12.5px] text-ink-3">
              SDK report ({k.lastDelivery.sdk}): {dropped.length ? <span className="text-warn">dropped {dropped.map(([r, n]) => `${n} (${r.replace("_", " ")})`).join(", ")}</span> : "nothing dropped"}
            </p>
          )}
        </div>
        {!k.revokedAt && (
          <div className="flex shrink-0 gap-2">
            <RotateKeyForm keyId={k.id} />
            <form action={revokeKeyAction}>
              <input type="hidden" name="keyId" value={k.id} />
              <PendingButton variant="danger" pendingLabel="Revoking…">Revoke</PendingButton>
            </form>
          </div>
        )}
      </div>
    </li>
  );
}

export default async function SdkPage({ searchParams }: PageProps<"/app/sdk">) {
  const sp = await searchParams;
  const ws = await currentWorkspace();
  const enabled = ingestEnabled();
  const invited = !!ws && (await workspaceAdmitted(ws.id));
  const open = selfServeOpen();
  // Reports whose post-ingest build was lost are built here (bounded), before the runs are listed.
  if (invited) await buildPendingRuns(ws.id, 3);
  const [keys, runs] = invited ? await Promise.all([listKeys(ws.id), listRuns(ws.id)]) : [[], []];
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "www.solace.fast";
  const origin = `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
  const lim = ingestLimits();
  const turnstile = turnstileSiteKey();

  return (
    <>
      <WsHeader
        title={<>Python SDK<Beta open={open} /></>}
        description="Instrument your own agent with the Solace SDK and investigate its runs here, alongside your OpenHands conversations."
      />
      <div className="grid max-w-4xl gap-6">
        {sp.joined && invited && <FormNotice>SDK ingestion is enabled for this workspace. Create a key below to start sending runs.</FormNotice>}
        {sp.revoked && <FormNotice>The key was revoked. Requests with it are refused from now on.</FormNotice>}
        {sp.error === "workspace" && <FormError>A workspace could not be created right now. Try again later.</FormError>}
        {sp.error === "rate-limited" && <FormError>Too many investigations. Wait a few minutes and try again.</FormError>}

        {!enabled ? (
          <Card title="Not enabled on this deployment">
            <p className="text-[14px] text-ink-2">
              SDK ingestion is an experimental beta and is turned off here. OpenHands Cloud remains the supported way to investigate agents:
              {" "}<Link href="/app/connect" className="font-medium text-accent-text hover:underline">connect an agent</Link>.
            </p>
          </Card>
        ) : open && !invited ? (
          <Card title="Get started with the Python SDK">
            <p className="text-[14px] text-ink-2">
              {ws ? "Enable SDK ingestion for this workspace" : "Create a free workspace for this browser"} to get an ingestion key. No account is needed: the workspace
              lives in this browser (you can attach more browsers from Settings). Each workspace may store up to {lim.workspaceMaxEvents.toLocaleString("en-US")} events and send{" "}
              {lim.workspaceDailyRequests} requests a day; raw events are kept {lim.retentionDays} days and reports {lim.reportRetentionDays} days.
            </p>
            {ws && <p className="mt-2 text-[12.5px] text-ink-3">Workspace <span className="font-mono" data-testid="workspace-id">{ws.id}</span></p>}
            {turnstile && <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce={h.get("x-nonce") ?? undefined} />}
            <JoinSdkForm hasWorkspace={!!ws} turnstileSiteKey={turnstile} />
          </Card>
        ) : !ws ? (
          <Card title="Start a workspace">
            <p className="text-[14px] text-ink-2">The beta is enabled per workspace. Start one for this browser to get its id, then ask the Solace team to add it.</p>
            <form action={startWorkspaceAction} className="mt-3">
              <PendingButton pendingLabel="Starting…">Start a workspace</PendingButton>
            </form>
          </Card>
        ) : !invited ? (
          <Card title="This workspace is not in the beta yet">
            <p className="text-[14px] text-ink-2">Ask the Solace team to add this workspace to the SDK beta, quoting its id:</p>
            <p className="mt-2 font-mono text-[14px] text-ink" data-testid="workspace-id">{ws.id}</p>
          </Card>
        ) : (
          <>
            <Card title="Ingestion keys">
              <p className="text-[13.5px] text-ink-2">
                A key lets an agent add events to this workspace. It cannot read anything, and it stops working when revoked or when this workspace expires.
              </p>
              <KeyRotation>
                {keys.length > 0 && <ul className="mt-2 divide-y divide-line">{keys.map((k) => <KeyRow key={k.id} k={k} />)}</ul>}
              </KeyRotation>
              <div className="mt-4 border-t border-line pt-4">
                <CreateKeyForm />
              </div>
              <p className="mt-3 text-[12.5px] text-ink-3">Workspace <span className="font-mono">{ws.id}</span> · at most {lim.maxActiveKeys} active keys.</p>
            </Card>

            <Card title="Quickstart">
              <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 font-mono text-[12.5px] leading-relaxed text-ink">{`# Not on PyPI: install from the Solace repository (needs Git and Python 3.9+)
${SDK_INSTALL_COMMAND}

export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=${origin}

import solace_sdk as solace

solace.init()   # content capture is OFF by default: only structure is sent
with solace.run("fix failing tests", agent="builder") as run:
    with run.tool("pytest", kind="shell") as call:
        result = subprocess.run(["pytest", "-q"])
        call.set_exit_code(result.returncode)
solace.shutdown()  # flushes; logs anything that could not be delivered`}</pre>
              <p className="mt-2 text-[12.5px] text-ink-3" data-testid="quickstart-powershell">
                Windows PowerShell: <span className="font-mono">$env:SOLACE_INGEST_KEY = &quot;solace_ik_...&quot;</span> and{" "}
                <span className="font-mono">$env:SOLACE_ENDPOINT = &quot;{origin}&quot;</span>. Step by step, including Windows:{" "}
                <a href={TUTORIAL_URL} className="font-medium text-accent-text hover:underline" target="_blank" rel="noreferrer">the Python SDK tutorial</a>.
              </p>
              <p className="mt-2 text-[12.5px] text-ink-3">
                By default only structure is sent (names, timings, statuses, exit codes, error types), never inputs, outputs or messages. Batches are sent every {lim.minFlushIntervalMs / 1000} s or {lim.maxEventsPerBatch} events.
              </p>
              <p className="mt-2 text-[12.5px] text-ink-3" data-testid="redaction-note">
                If you turn content capture on, captured text is redacted twice: by the SDK before it leaves your process, and again by Solace before it is stored. Both passes match
                known secret patterns, so they can miss secrets and are not a guarantee. Capture only what you would be comfortable sending.
              </p>
            </Card>

            <Card title="Runs">
              {runs.length === 0 ? (
                <Empty title="No runs received yet">Runs appear here as soon as the SDK sends their first events.</Empty>
              ) : (
                <div className="-mx-4 -my-4 overflow-x-auto sm:-mx-5">
                  <table className="w-full min-w-[720px] text-left text-[14px]" data-testid="runs-table">
                    <thead className="border-b border-line text-[12.5px] text-ink-3">
                      <tr>
                        <th className="px-5 py-3 font-medium">Run</th>
                        <th className="px-3 py-3 font-medium">State</th>
                        <th className="px-3 py-3 text-right font-medium">Events</th>
                        <th className="px-3 py-3 font-medium">Delivery</th>
                        <th className="px-3 py-3 font-medium">Last event received</th>
                        <th className="px-5 py-3 font-medium">Investigation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {runs.map((r) => {
                        const issues = [r.missing && `${r.missing} missing`, r.droppedBySdk && `${r.droppedBySdk} dropped by SDK`, r.lateEvents && `${r.lateEvents} late`, r.conflictingEnds && `${r.conflictingEnds} extra end`].filter(Boolean);
                        return (
                          <tr key={r.runId} className="align-top hover:bg-surface-2" data-testid="run-row">
                            <td className="max-w-[260px] px-5 py-3">
                              <span className="block truncate font-medium text-ink">{r.name ?? `Run ${r.runId.slice(0, 12)}`}</span>
                              <span className="block truncate font-mono text-[12px] text-ink-3">{r.runId}{r.agent ? ` · ${r.agent}` : ""}</span>
                            </td>
                            <td className={`whitespace-nowrap px-3 py-3 ${STATE[r.state].tone}`}>{STATE[r.state].text}{r.endStatus ? ` (${r.endStatus})` : ""}</td>
                            <td className="px-3 py-3 text-right tabular-nums">{r.events.toLocaleString("en-US")}</td>
                            <td className="px-3 py-3 text-[13px]">{issues.length ? <span className="text-warn">{issues.join(", ")}</span> : <span className="text-ink-3">complete</span>}</td>
                            <td className="whitespace-nowrap px-3 py-3 text-ink-2"><When at={r.lastReceivedAt} /></td>
                            <td className="px-5 py-3">
                              {r.investigationId && !r.reportStale ? (
                                <Link href={`/app/investigations/${r.investigationId}`} className="text-[13px] font-medium text-accent-text hover:underline">Open</Link>
                              ) : (
                                <form action={investigateRunAction}>
                                  <input type="hidden" name="runId" value={r.runId} />
                                  <button type="submit" className={buttonClass.secondary}>{r.investigationId ? "Update" : "Investigate now"}</button>
                                </form>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        )}

        <Card title="Where your data lives">
          <p className="text-[13.5px] text-ink-2">
            This workspace is anonymous and lives in the browsers attached to it. Agents sending events do not keep it alive: it is deleted {WORKSPACE_DAYS} days after one of its
            browsers last opened it, together with its keys and runs. To keep a way back in if this browser&rsquo;s cookies are cleared, create a recovery code or attach another browser in{" "}
            <Link href="/app/settings#browsers" className="tap inline-block whitespace-nowrap font-medium text-accent-text hover:underline">Settings</Link>. Raw events are kept {lim.retentionDays} days; SDK investigation reports
            {" "}{lim.reportRetentionDays} days.
          </p>
        </Card>
      </div>
    </>
  );
}
