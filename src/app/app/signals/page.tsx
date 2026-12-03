import type { Metadata } from "next";
import Link from "next/link";
import { Card, ConfidenceText, Empty, LinkButton, Prose, SeverityBadge, When, WsHeader } from "@/components/workspace/ui";
import { currentWorkspace } from "@/lib/workspace/identity";
import { listSignals, sourceLabel } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Signals" };

export default async function SignalsPage() {
  const ws = await currentWorkspace();
  const signals = ws ? await listSignals(ws.id, 200) : [];
  return (
    <>
      <WsHeader title="Signals" description="Findings that need attention, most severe first. Each one links to the investigation and the steps it rests on." />
      <Card>
        {signals.length === 0 ? (
          <Empty title="No signals" action={<LinkButton href="/app/agents" variant="secondary">Investigate an execution</LinkButton>}>
            Signals come from findings in your investigations: failures, repeated failures, rejected or high-risk actions.
          </Empty>
        ) : (
          <ul className="-my-2 divide-y divide-line" data-testid="signals">
            {signals.map((s) => (
              <li key={`${s.investigationId}-${s.finding.id}`} className="py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={s.finding.severity} />
                  <ConfidenceText confidence={s.finding.confidence} />
                  <span className="text-[12.5px] text-ink-3">· <When at={s.at} /></span>
                </div>
                <p className="mt-1.5 text-[15px] font-semibold text-ink"><Prose text={s.finding.title} /></p>
                <p className="mt-0.5 text-[14px] text-ink-2"><Prose text={s.finding.detail} /></p>
                {s.finding.recommendation && <p className="mt-1 text-[13.5px] text-ink"><b className="font-semibold">Recommendation:</b> <Prose text={s.finding.recommendation} /></p>}
                <p className="mt-2 text-[13px] wrap-anywhere">
                  <Link href={`/app/investigations/${s.investigationId}#${s.finding.id}`} className="font-medium text-accent-text hover:underline">
                    View evidence in “{s.investigationName}”
                  </Link>
                  <span className="text-ink-3"> · {sourceLabel(s.agentName, s.source)} · {s.finding.steps.length} step{s.finding.steps.length === 1 ? "" : "s"}</span>
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
