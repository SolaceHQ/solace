import type { Metadata } from "next";
import Link from "next/link";
import { Card, Empty, InvestigationStatusBadge, LinkButton, SeverityBadge, When, WsHeader, buttonClass } from "@/components/workspace/ui";
import { currentWorkspace } from "@/lib/workspace/identity";
import { ingestEnabled } from "@/lib/ingest/keys";
import { buildPendingRuns } from "@/lib/ingest/runs";
import { listAgents, listInvestigations, sourceLabel } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Investigations" };

const select = "h-10 rounded-md border border-line-strong bg-surface px-3 text-[14px] text-ink focus:border-accent focus:outline-none";

export default async function InvestigationsPage({ searchParams }: PageProps<"/app/investigations">) {
  const ws = await currentWorkspace();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).slice(0, 200) : "");
  const q = one("q").trim().toLowerCase();
  const agent = one("agent");
  const status = one("status");
  const severity = one("severity");
  // SDK reports whose post-ingest build was lost are built here (bounded), so they are listed.
  if (ws && ingestEnabled()) await buildPendingRuns(ws.id, 3);
  const [all, agents] = ws ? await Promise.all([listInvestigations(ws.id), listAgents(ws.id)]) : [[], []];
  const list = all.filter(
    (i) =>
      (!q || i.name.toLowerCase().includes(q) || i.sourceRef.toLowerCase().includes(q) || (i.agentName ?? "").toLowerCase().includes(q)) &&
      (!agent || i.agentId === agent) &&
      (!status || (status === "flagged" ? i.maxSeverity === "high" || i.maxSeverity === "medium" : i.status === status)) &&
      (!severity || i.maxSeverity === severity),
  );
  const filtered = !!(q || agent || status || severity);

  return (
    <>
      <WsHeader title="Investigations" description="Every execution you have reconstructed, with its findings." actions={<div className="flex flex-wrap gap-2"><LinkButton href="/app/shared" variant="secondary">Investigate a shared link</LinkButton><LinkButton href="/app/agents">New investigation</LinkButton></div>} />
      <form role="search" className="mb-5 grid gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto]" action="/app/investigations">
        <label className="sr-only" htmlFor="inv-q">Search investigations</label>
        <input id="inv-q" name="q" defaultValue={one("q")} placeholder="Search by name, agent or conversation id" className={`${select} w-full`} />
        <label className="sr-only" htmlFor="inv-agent">Agent</label>
        <select id="inv-agent" name="agent" defaultValue={agent} className={`${select} min-w-0 max-w-full sm:max-w-[14rem]`}>
          <option value="">All agents</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="inv-status">Status</label>
        <select id="inv-status" name="status" defaultValue={status} className={select}>
          <option value="">Any status</option>
          <option value="completed">Completed</option>
          <option value="flagged">Flagged</option>
          <option value="failed">Could not investigate</option>
        </select>
        <label className="sr-only" htmlFor="inv-sev">Highest severity</label>
        <select id="inv-sev" name="severity" defaultValue={severity} className={select}>
          <option value="">Any severity</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <button type="submit" className={buttonClass.secondary}>Apply</button>
      </form>

      <Card>
        {list.length === 0 ? (
          filtered ? (
            <Empty title="No investigations match these filters" action={<Link href="/app/investigations" className="text-[14px] font-medium text-accent-text hover:underline">Clear filters</Link>} />
          ) : (
            <Empty title="No investigations yet" action={<LinkButton href="/app/agents">Choose an execution to investigate</LinkButton>}>
              Investigations are created from executions of agents you have connected, or from a{" "}
              <Link href="/app/shared" className="font-medium text-accent-text hover:underline">publicly shared OpenHands conversation link</Link>.
            </Empty>
          )
        ) : (
          <div className="-mx-4 -my-4 overflow-x-auto sm:-mx-5">
            <table className="w-full min-w-[720px] text-left text-[14px]" data-testid="investigations-table">
              <thead className="border-b border-line text-[12.5px] text-ink-3">
                <tr>
                  <th className="px-5 py-3 font-medium">Investigation</th>
                  <th className="px-3 py-3 font-medium">Agent</th>
                  <th className="px-3 py-3 font-medium">Status</th>
                  <th className="px-3 py-3 font-medium">Findings</th>
                  <th className="px-5 py-3 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {list.map((i) => (
                  <tr key={i.id} className="hover:bg-surface-2">
                    <td className="max-w-[320px] px-5 py-3">
                      <Link href={`/app/investigations/${i.id}`} className="block truncate font-medium text-ink hover:text-accent-text">{i.name}</Link>
                      <span className="font-mono text-[12px] text-ink-3">{i.sourceRef}</span>
                    </td>
                    <td className="max-w-[200px] truncate px-3 py-3 text-ink-2" title={i.agentName ?? undefined}>{sourceLabel(i.agentName, i.source)}</td>
                    <td className="px-3 py-3"><InvestigationStatusBadge status={i.status} executionStatus={i.executionStatus} /></td>
                    <td className="px-3 py-3">
                      {i.status === "failed" ? (
                        <span className="text-ink-3">n/a</span>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <span className="tabular-nums">{i.findingsCount}</span>
                          {i.maxSeverity && <SeverityBadge severity={i.maxSeverity} />}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-ink-2"><When at={i.updatedAt} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-4 text-[13px] text-ink-3">
        Want to see what an investigation looks like first? <Link href="/app/investigations/example" className="font-medium text-accent-text hover:underline">Open the example</Link> (illustrative, not your data).
      </p>
    </>
  );
}
