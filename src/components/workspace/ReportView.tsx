import type { ReactNode } from "react";
import { AlertTriangle, Check, CircleSlash, MessageSquare, RotateCcw, X } from "lucide-react";
import { cx } from "@/components/ui/cx";
import type { AgentReport, TimelineStep, ToolStep } from "@/lib/agents/types";
import { Card, ConfidenceText, Prose, SeverityBadge, When, duration } from "./ui";

/** Labels for current rules, and for rules in investigations stored before the v2 analysis. */
const RULE_LABEL: Record<string, string> = {
  "run-ended-with-error": "Run ended with an error",
  "unresolved-failure": "Unresolved failure",
  "recovered-failure": "Recovered failure",
  "rejected-action": "Blocked action",
  "recurring-failure-pattern": "Recurring pattern",
  "high-risk-action": "High-risk action",
  "missing-result": "Missing result",
  "unrecovered-failure": "Unrecovered failure",
  "repeated-failure": "Repeated failure",
  "recovered-retry": "Recovered by retry",
  "execution-error": "Execution error",
};

const RECOVERY_LABEL: Record<string, string> = { "blind-retry": "identical retry", "changed-retry": "changed retry", "fixed-then-rerun": "fixed, then re-ran" };

const STEP_STATUS: Record<ToolStep["status"], { label: string; cls: string; icon: typeof Check }> = {
  succeeded: { label: "Succeeded", cls: "border-accent-text bg-accent-soft text-accent-text", icon: Check },
  failed: { label: "Failed", cls: "border-danger bg-danger-soft text-danger", icon: X },
  rejected: { label: "Rejected", cls: "border-warn bg-warn-soft text-warn", icon: CircleSlash },
  "no-result": { label: "No result recorded", cls: "border-line-strong bg-surface-2 text-ink-3", icon: CircleSlash },
};

function stepAnchor(id: string) {
  return `step-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function Pre({ label, text }: { label: string; text: string | null }) {
  if (!text) return null;
  return (
    <details className="group mt-2 rounded-md border border-line">
      <summary className="flex min-h-11 cursor-pointer select-none items-center px-3 text-[12.5px] font-medium text-ink-2 hover:bg-surface-2">{label}</summary>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-line bg-surface-2 px-3 py-2 font-mono text-[12px] leading-relaxed text-ink">{text}</pre>
    </details>
  );
}

/**
 * Evidence links as small chips: 32 px tall and at least 44 px wide, with a 44 px tall hit area (.tap).
 * Rows wrap with 12 px between them, so neighbouring hit areas never overlap on touch screens.
 */
const chip =
  "tap inline-flex h-8 min-w-11 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-line bg-surface px-2.5 text-[12.5px] font-medium text-accent-text hover:border-accent-ring hover:bg-accent-soft";

function ChipRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("flex flex-wrap items-center gap-x-2 gap-y-3", className)}>{children}</div>;
}

function RowLabel({ children }: { children: ReactNode }) {
  return <span className="text-[12.5px] text-ink-3">{children}</span>;
}

function CitedBy({ ids }: { ids: string[] | undefined }) {
  if (!ids?.length) return null;
  return (
    <ChipRow className="mt-3">
      <RowLabel>Cited by</RowLabel>
      {ids.map((id) => (
        <a key={id} href={`#${id}`} className={chip}>
          {id}
        </a>
      ))}
    </ChipRow>
  );
}

function Step({ s, byId, cited }: { s: TimelineStep; byId: Map<string, TimelineStep>; cited: Map<string, string[]> }) {
  if (s.type !== "tool") {
    const err = s.type === "error";
    return (
      <li id={stepAnchor(s.id)} className="relative flex gap-3 pb-6 last:pb-0">
        <span className={cx("z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2 bg-surface", err ? "border-danger text-danger" : "border-line-strong text-ink-3")} aria-hidden>
          {err ? <AlertTriangle className="size-3.5" strokeWidth={2.5} /> : <MessageSquare className="size-3.5" strokeWidth={2} />}
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-[13px] text-ink-3">
            #{s.seq} · {err ? <span className="font-medium text-danger">Error</span> : `Message from ${s.role}`} {s.at && <>· <When at={s.at} /></>}
          </p>
          <p className={cx("mt-1 whitespace-pre-wrap break-words text-[14px]", err ? "text-danger" : "text-ink-2")}>{s.text}</p>
          <p className="mt-1 font-mono text-[11.5px] text-ink-3">event {s.eventId}</p>
          <CitedBy ids={cited.get(s.id)} />
        </div>
      </li>
    );
  }
  const st = STEP_STATUS[s.status];
  const Icon = st.icon;
  const retried = s.retryOf ? byId.get(s.retryOf) : null;
  return (
    <li id={stepAnchor(s.id)} className="relative flex gap-3 pb-6 last:pb-0" data-step-status={s.status}>
      <span className={cx("z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2", st.cls)} aria-hidden>
        <Icon className="size-3.5" strokeWidth={3} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono text-[14px] font-semibold text-ink">{s.tool}</span>
          {s.actor && <span className="text-[12.5px] text-ink-3" data-testid="step-actor">by {s.actor}</span>}
          <span className={cx("rounded px-1.5 py-0.5 text-[11.5px] font-medium", st.cls.replace(/border-\S+/g, ""))}>{st.label}</span>
          <span className="font-mono text-[12.5px] text-ink-3">{duration(s.durationMs)}</span>
          {s.riskFlag && <span className="rounded bg-danger-soft px-1.5 py-0.5 text-[11.5px] font-medium text-danger">Agent marked high risk</span>}
          {retried && (
            <a href={`#${stepAnchor(retried.id)}`} className={chip}>
              <RotateCcw className="size-3" aria-hidden /> Retry of #{retried.seq}
            </a>
          )}
        </div>
        <p className="mt-0.5 break-words text-[13.5px] text-ink-2">
          #{s.seq} · {s.label}
          {s.startedAt && <> · <When at={s.startedAt} /></>}
        </p>
        {s.failure && <p className="mt-1.5 rounded-md bg-danger-soft px-2.5 py-1.5 text-[13px] text-danger">{s.failure}</p>}
        <Pre label="Input" text={s.input} />
        <Pre label="Output" text={s.output} />
        <p className="mt-1.5 font-mono text-[11.5px] text-ink-3">
          call {s.id}
          {s.actionEventId && <> · action event {s.actionEventId}</>}
          {s.resultEventId && <> · result event {s.resultEventId}</>}
        </p>
        <CitedBy ids={cited.get(s.id)} />
      </div>
    </li>
  );
}

/** Full investigation: summary, findings (each linked to its evidence), timeline, limitations. */
const READ_FROM: Record<string, string> = {
  "solace-sdk": "Built from the events the SDK sent, at",
  openhands: "Events read from OpenHands at",
  opentelemetry: "Built from the imported OpenTelemetry trace, at",
  "openai-agents": "Built from the imported OpenAI Agents SDK trace, at",
  onchain: "Transactions read from the chain at",
  "public-feed": "Read from the agent's public feed at",
};

export function ReportView({ report }: { report: AgentReport }) {
  const byId = new Map(report.timeline.map((s) => [s.id, s]));
  const cited = new Map<string, string[]>();
  for (const f of report.findings) for (const id of f.steps) cited.set(id, [...(cited.get(id) ?? []), f.id]);
  const rc = report.rootCause;
  const st = report.stats;
  return (
    <div className="grid gap-6">
      <Card title="Summary">
        <p className="text-[15px] leading-relaxed text-ink"><Prose text={report.summary} /></p>
        {rc && (
          <div className="mt-4 rounded-lg border border-line p-3.5" data-testid="root-cause">
            <p className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
              Probable root cause <ConfidenceText confidence={rc.confidence} />
              <span className="text-[12px] font-normal text-ink-3">· inferred</span>
            </p>
            <p className="mt-1 text-[14px] leading-relaxed text-ink-2"><Prose text={rc.statement} /></p>
            <ChipRow className="mt-3">
              <RowLabel>Evidence</RowLabel>
              {rc.steps.map((id) => (
                <a key={id} href={`#${stepAnchor(id)}`} className={chip}>
                  step #{byId.get(id)?.seq ?? "?"}
                </a>
              ))}
              {rc.findingId && (
                <a href={`#${rc.findingId}`} className={chip}>
                  finding {rc.findingId}
                </a>
              )}
            </ChipRow>
          </div>
        )}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-5">
          {[
            ["Events", st.events],
            ["Tool calls", st.toolCalls],
            ["Failures", st.failures],
            ["Retries", st.retries],
            ["Duration", duration(st.durationMs)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg bg-surface-2 px-3 py-2">
              <dt className="text-ink-3">{k}</dt>
              <dd className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card title={`Findings (${report.findings.length})`}>
        {report.findings.length === 0 ? (
          <p className="text-[14px] text-ink-2">No failures, retries, rejections or high-risk actions were found in the recorded events. That does not prove the execution was correct; see the limitations below.</p>
        ) : (
          <ul className="grid gap-3" data-testid="findings">
            {report.findings.map((f) => (
              <li key={f.id} id={f.id} className="scroll-mt-24 rounded-lg border border-line p-4 target:border-accent target:ring-2 target:ring-accent-ring">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={f.severity} />
                  <span className="text-[12.5px] font-medium text-ink-2">{RULE_LABEL[f.rule] ?? f.rule}</span>
                  <ConfidenceText confidence={f.confidence} />
                  {f.basis === "inferred" && <span className="text-[12px] text-ink-3">· inferred</span>}
                  {f.recovery && <span className="text-[12px] text-ink-3">· {RECOVERY_LABEL[f.recovery]}</span>}
                </div>
                <p className="mt-2 text-[15px] font-semibold text-ink"><Prose text={f.title} /></p>
                <p className="mt-1 text-[14px] text-ink-2"><Prose text={f.detail} /></p>
                {f.recommendation && (
                  <p className="mt-2 rounded-md bg-accent-soft px-3 py-2 text-[13.5px] text-ink" data-testid="recommendation">
                    <b className="font-semibold">Recommendation:</b> <Prose text={f.recommendation} />
                  </p>
                )}
                <ChipRow className="mt-3">
                  <RowLabel>Evidence</RowLabel>
                  {f.steps.map((id) => {
                    const s = byId.get(id);
                    return (
                      <a key={id} href={`#${stepAnchor(id)}`} className={chip}>
                        step #{s?.seq ?? "?"}
                        {s?.type === "tool" ? ` (${s.tool})` : ""}
                      </a>
                    );
                  })}
                  {f.related?.length ? (
                    <>
                      <RowLabel>Related</RowLabel>
                      {f.related.map((id) => (
                        <a key={id} href={`#${id}`} className={chip}>
                          {id}
                        </a>
                      ))}
                    </>
                  ) : null}
                </ChipRow>
                {f.events.length > 0 && <p className="mt-2 font-mono text-[11.5px] text-ink-3">events {f.events.join(", ")}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Execution timeline">
        {report.timeline.length === 0 ? (
          <p className="text-[14px] text-ink-2">No tool calls or messages were recorded for this execution.</p>
        ) : (
          <ol className="relative before:absolute before:bottom-3 before:left-[13px] before:top-3 before:w-px before:bg-line-strong" data-testid="timeline">
            {report.timeline.map((s) => (
              <Step key={s.id} s={s} byId={byId} cited={cited} />
            ))}
          </ol>
        )}
      </Card>

      <Card title="Limitations">
        <ul className="list-disc space-y-1.5 pl-5 text-[14px] text-ink-2">
          {report.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <p className="mt-3 text-[12.5px] text-ink-3">
          {READ_FROM[report.framework] ?? "Events read at"} <When at={report.fetchedAt} />. Findings are derived from those recorded events only; retries are inferred from the same tool and target being called again after a failure.
        </p>
      </Card>
    </div>
  );
}
