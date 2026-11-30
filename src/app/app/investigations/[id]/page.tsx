import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Box } from "lucide-react";
import { ReportView } from "@/components/workspace/ReportView";
import { Card, InvestigationStatusBadge, LinkButton, When } from "@/components/workspace/ui";
import { requireUser } from "@/lib/auth/session";
import { getInvestigation } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Investigation" };

export default async function InvestigationPage({ params }: PageProps<"/app/investigations/[id]">) {
  const { id } = await params;
  const user = await requireUser(`/app/investigations/${encodeURIComponent(id)}`);
  const inv = await getInvestigation(user.id, id);
  if (!inv) notFound();
  const c = inv.report?.conversation;

  return (
    <>
      <Link href="/app/investigations" className="text-[13px] font-medium text-accent-text hover:underline">
        ← Investigations
      </Link>
      <div className="mb-6 mt-3 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-line-strong">
            <Box className="size-5" strokeWidth={1.75} aria-hidden />
          </span>
          <div className="min-w-0">
            <h1 className="break-words text-[26px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[30px]">{inv.name}</h1>
            <p className="mt-1 text-[13.5px] text-ink-2">
              {inv.agentName ?? "Removed agent"} · OpenHands · conversation <span className="font-mono">{inv.sourceRef}</span>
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
