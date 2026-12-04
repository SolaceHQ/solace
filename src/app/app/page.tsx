import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ExecutionPreview, EXAMPLE_STEPS, type PreviewStep } from "@/components/site/ExecutionPreview";
import { AgentStatusBadge, Card, Empty, FormNotice, InvestigationStatusBadge, LinkButton, Metric, Prose, SeverityBadge, When } from "@/components/workspace/ui";
import { currentWorkspace } from "@/lib/workspace/identity";
import type { ToolStep } from "@/lib/agents/types";
import { getInvestigation, listAgents, listInvestigations, listSignals, overviewMetrics, sourceLabel } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Overview" };

const toPreview = (s: ToolStep): PreviewStep => ({ name: s.tool, status: s.status, durationMs: s.durationMs, tag: s.status === "failed" ? "Failed" : "Tool call" });

export default async function OverviewPage({ searchParams }: PageProps<"/app">) {
  const sp = await searchParams;
  const ws = await currentWorkspace();
  const [metrics, investigations, signals, agents] = ws
    ? await Promise.all([overviewMetrics(ws.id), listInvestigations(ws.id, 6), listSignals(ws.id, 5), listAgents(ws.id)])
    : [{ agentsObserved: 0, openhandsAgents: 0, sdkAgents: 0, investigations: 0, eventsReconstructed: 0, flaggedExecutions: 0 }, [], [], []];
  const latest = investigations.find((i) => i.status === "completed");
  const latestReport = latest && ws ? (await getInvestigation(ws.id, latest.id))?.report : null;
  const tools = (latestReport?.timeline.filter((s): s is ToolStep => s.type === "tool") ?? []).slice(-4);
  const nothingYet = agents.length === 0 && investigations.length === 0 && metrics.sdkAgents === 0;

  return (
    <>
      <div className="mb-10 grid items-center gap-8 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <h1 className="text-[36px] font-semibold leading-[1.05] tracking-[-0.04em] text-ink sm:text-[48px]">Understand what your agents do.</h1>
          <p className="mt-4 text-[16px] text-ink-2">Investigate execution. Reconstruct behaviour. Find what went wrong.</p>
        </div>
        {tools.length > 0 && latest ? (
          <Link href={`/app/investigations/${latest.id}`} className="block rounded-xl transition-shadow hover:shadow-[0_6px_20px_-12px_rgba(14,18,16,0.25)]">
            <ExecutionPreview variant="track" steps={tools.map(toPreview)} subtitle={`Latest investigation: ${latest.name}${tools.length < (latestReport?.stats.toolCalls ?? 0) ? " (last 4 tool calls)" : ""}`} status={{ label: "", tone: "neutral" }} />
          </Link>
        ) : (
          <ExecutionPreview variant="track" steps={EXAMPLE_STEPS} subtitle="Example execution, for illustration. Your first investigation will appear here." status={{ label: "", tone: "neutral" }} example />
        )}
      </div>

      {sp.deleted && (
        <div className="mb-6">
          <FormNotice>This browser&apos;s workspace and everything in it were deleted.</FormNotice>
        </div>
      )}
      {sp.attached && ws && (
        <div className="mb-6">
          <FormNotice>This browser is now attached to the workspace. Its other browsers keep their access; you can review them in Settings.</FormNotice>
        </div>
      )}
      {sp.detached && (
        <div className="mb-6">
          <FormNotice>This browser was detached from the workspace. The workspace stays available to its other browsers.</FormNotice>
        </div>
      )}

      {nothingYet && (
        <div className="mb-8 flex flex-col gap-4 rounded-xl border border-accent-ring bg-accent-soft p-5 sm:flex-row sm:items-center sm:justify-between" data-testid="get-started">
          <div>
            <p className="text-[15px] font-semibold text-ink">Connect an agent to start investigating. No account needed.</p>
            <p className="mt-0.5 text-[14px] text-ink-2">Nothing here is filled in until Solace has read real executions from an agent you connect. Want a look first? Open the example investigation.</p>
            {!ws && (
              <p className="mt-1.5 text-[13px] text-ink-2">
                Already using Solace in another browser? <Link href="/app/recover" className="tap inline-block whitespace-nowrap font-medium text-accent-text hover:underline">Attach this browser</Link> with a transfer link or recovery code.
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <LinkButton href="/app/connect">Connect agent</LinkButton>
            <LinkButton href="/app/shared" variant="secondary">Investigate a shared link</LinkButton>
            <LinkButton href="/app/investigations/example" variant="secondary">View example</LinkButton>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="overview-metrics">
        <Metric label="Agents observed" value={metrics.agentsObserved} hint={metrics.sdkAgents ? `${metrics.openhandsAgents} OpenHands · ${metrics.sdkAgents} SDK` : "Connected and verified"} />
        <Metric label="Investigations" value={metrics.investigations} hint="Completed" />
        <Metric label="Events reconstructed" value={metrics.eventsReconstructed} hint="Across all investigations" />
        <Metric label="Flagged executions" value={metrics.flaggedExecutions} hint="Medium or high findings" />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card title="Recent investigations" action={<Link href="/app/investigations" className="tap whitespace-nowrap text-[13px] font-medium text-accent-text hover:underline">View all</Link>}>
          {investigations.length === 0 ? (
            <Empty title="No investigations yet">Pick an execution from a connected agent to reconstruct it.</Empty>
          ) : (
            <ul className="-my-2 divide-y divide-line">
              {investigations.map((i) => (
                <li key={i.id}>
                  <Link href={`/app/investigations/${i.id}`} className="flex flex-col gap-1.5 py-3 hover:bg-surface-2 sm:flex-row sm:items-center sm:gap-4 sm:px-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14.5px] font-medium text-ink">{i.name}</p>
                      <p className="truncate text-[12.5px] text-ink-3">
                        {sourceLabel(i.agentName, i.source)} · <When at={i.updatedAt} />
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {i.maxSeverity && <SeverityBadge severity={i.maxSeverity} />}
                      <InvestigationStatusBadge status={i.status} executionStatus={i.executionStatus} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid min-w-0 content-start gap-6">
          <Card title="Signals" action={<Link href="/app/signals" className="tap whitespace-nowrap text-[13px] font-medium text-accent-text hover:underline">View all</Link>}>
            {signals.length === 0 ? (
              <Empty title="No signals">Findings from your investigations appear here.</Empty>
            ) : (
              <ul className="-my-2 divide-y divide-line">
                {signals.map((s) => (
                  <li key={`${s.investigationId}-${s.finding.id}`}>
                    <Link href={`/app/investigations/${s.investigationId}#${s.finding.id}`} className="flex items-start gap-3 py-3 hover:bg-surface-2 sm:px-2">
                      <SeverityBadge severity={s.finding.severity} />
                      <span className="min-w-0">
                        <span className="block text-[14px] font-medium text-ink"><Prose text={s.finding.title} /></span>
                        <span className="block truncate text-[12.5px] text-ink-3">{s.investigationName}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Connected agents" action={<Link href="/app/agents" className="tap whitespace-nowrap text-[13px] font-medium text-accent-text hover:underline">Manage</Link>}>
            {agents.length === 0 ? (
              <Empty title="No agents connected" action={<LinkButton href="/app/connect" variant="secondary">Connect agent <ArrowRight className="size-4" aria-hidden /></LinkButton>} />
            ) : (
              <ul className="-my-2 divide-y divide-line">
                {agents.map((a) => (
                  <li key={a.id}>
                    <Link href={`/app/agents/${a.id}`} className="flex items-center justify-between gap-3 py-3 hover:bg-surface-2 sm:px-2">
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-medium text-ink">{a.name}</span>
                        <span className="block text-[12.5px] text-ink-3">OpenHands Cloud</span>
                      </span>
                      <AgentStatusBadge status={a.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
