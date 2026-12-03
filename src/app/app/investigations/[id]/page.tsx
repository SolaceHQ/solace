import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Box } from "lucide-react";
import { ReportView } from "@/components/workspace/ReportView";
import { TruncatedHeading } from "@/components/workspace/TruncatedHeading";
import { Card, InvestigationStatusBadge, LinkButton, When } from "@/components/workspace/ui";
import { currentWorkspace } from "@/lib/workspace/identity";
import { getInvestigation, sourceLabel } from "@/lib/workspace/service";
import { refreshIfStale } from "@/lib/ingest/runs";

export const metadata: Metadata = { title: "Investigation" };

export default async function InvestigationPage({ params }: PageProps<"/app/investigations/[id]">) {
  const { id } = await params;
  const ws = await currentWorkspace();
  // An SDK run that received events since its report was built is rebuilt first (at most once a minute).
  if (ws) await refreshIfStale(ws.id, id);
  const inv = ws ? await getInvestigation(ws.id, id) : null;
  if (!inv) notFound();
  const c = inv.report?.conversation;

  return (
    <>
      <Link href="/app/investigations" className="inline-flex min-h-11 items-center text-[13px] font-medium text-accent-text hover:underline">
        ← Investigations
      </Link>
      <div className="mb-6 mt-1 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-line-strong">
            <Box className="size-5" strokeWidth={1.75} aria-hidden />
          </span>
          <div className="min-w-0">
            <TruncatedHeading text={inv.name} className="text-[26px] leading-tight sm:text-[30px]" />
            <p className="mt-1 text-[13.5px] text-ink-2 wrap-anywhere">
              {inv.source === "sdk" ? (
                <>{inv.agentName ? <><span data-testid="sdk-agent">{inv.agentName}</span> · </> : null}Python SDK (experimental) · run <span className="font-mono">{inv.sourceRef}</span></>
              ) : (
                <>{sourceLabel(inv.agentName, inv.source)} · OpenHands · conversation <span className="font-mono">{inv.sourceRef}</span></>
              )}
            </p>
          </div>
        </div>
        <InvestigationStatusBadge status={inv.status} executionStatus={inv.executionStatus} />
      </div>

      {inv.status === "failed" || !inv.report ? (
        <Card title="This execution could not be investigated">
          <p className="text-[14px] text-ink-2">{inv.error ?? "The agent's events could not be read."}</p>
          <p className="mt-2 text-[13px] text-ink-3">
            Attempted <When at={inv.createdAt} />. Nothing was reconstructed, so there are no findings.
          </p>
          {inv.agentId && (
            <div className="mt-4">
              <LinkButton href={`/app/agents/${inv.agentId}`} variant="secondary">Check the agent connection</LinkButton>
            </div>
          )}
        </Card>
      ) : (
        <>
          <dl className="mb-6 grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-4">
            <div><dt className="text-ink-3">Model</dt><dd className="text-ink">{c?.model ?? "Not recorded"}</dd></div>
            <div><dt className="text-ink-3">Repository</dt><dd className="break-words text-ink">{c?.repository ?? "Not recorded"}</dd></div>
            <div><dt className="text-ink-3">Started</dt><dd className="text-ink"><When at={c?.createdAt ?? null} /></dd></div>
            <div><dt className="text-ink-3">Investigated</dt><dd className="text-ink"><When at={inv.createdAt} /></dd></div>
          </dl>
          <ReportView report={inv.report} />
        </>
      )}
    </>
  );
}
