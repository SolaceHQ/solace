import { Box, Check, X } from "lucide-react";
import { cx } from "@/components/ui/cx";

export interface PreviewStep {
  name: string;
  status: "succeeded" | "failed" | "rejected" | "no-result";
  durationMs: number | null;
  tag: string;
}

export const EXAMPLE_STEPS: PreviewStep[] = [
  { name: "read_file", status: "succeeded", durationMs: 1200, tag: "Tool call" },
  { name: "write_file", status: "failed", durationMs: 2800, tag: "Failed" },
  { name: "retry_write", status: "succeeded", durationMs: 1100, tag: "Completed" },
];

const dur = (ms: number | null) => (ms === null ? "n/a" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}s`);

function StatusDot({ s }: { s: PreviewStep["status"] }) {
  const ok = s === "succeeded";
  return (
    <span className={cx("inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2", ok ? "border-accent-text bg-accent-soft text-accent-text" : s === "no-result" ? "border-line-strong bg-surface-2 text-ink-3" : "border-danger bg-danger-soft text-danger")} aria-hidden>
      {ok ? <Check className="size-3.5" strokeWidth={3} /> : <X className="size-3.5" strokeWidth={3} />}
    </span>
  );
}

const statusText: Record<PreviewStep["status"], string> = { succeeded: "Completed", failed: "Failed", rejected: "Rejected", "no-result": "No result" };

/**
 * Execution reconstruction card: an agent execution as tool calls with status, duration, failures and
 * retries. `example` marks illustrative content; it is always labelled as such and never mixed with data.
 */
export function ExecutionPreview({
  steps,
  agent = "OpenHands",
  subtitle,
  status,
  example,
  variant = "card",
}: {
  steps: PreviewStep[];
  agent?: string;
  subtitle: string;
  status: { label: string; tone: "ok" | "bad" | "neutral" };
  example?: boolean;
  variant?: "card" | "track";
}) {
  if (variant === "track") {
    // Horizontal track (workspace overview): nodes joined by a line.
    return (
      <figure className="rounded-xl border border-line-strong bg-surface p-4 sm:p-5" data-testid="execution-preview" data-example={example ? "true" : "false"}>
        <div className="flex items-center justify-between gap-2">
          <span className="rounded border border-ink px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-ink">Execution reconstruction</span>
          {example && <span className="rounded bg-info-soft px-2 py-0.5 text-[11px] font-medium text-info">Example</span>}
        </div>
        <ol className="relative mt-5 grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(1, steps.length)}, minmax(0, 1fr))` }}>
          <span aria-hidden className="absolute left-[16%] right-[16%] top-3 h-px bg-ink/70" />
          {steps.map((s, i) => (
            <li key={i} className="relative flex flex-col items-center text-center">
              <StatusDot s={s.status} />
              <span className="mt-2 max-w-full truncate font-mono text-[12.5px] font-semibold text-ink">{s.name}</span>
              <span className={cx("mt-0.5 font-mono text-[11.5px]", s.status === "succeeded" ? "text-accent-text" : "text-danger")}>{statusText[s.status]}</span>
              <span className="mt-0.5 font-mono text-[11.5px] text-ink-3">{dur(s.durationMs)}</span>
            </li>
          ))}
        </ol>
        <figcaption className="mt-4 text-[12px] text-ink-3">{subtitle}</figcaption>
      </figure>
    );
  }
  return (
    <figure className="relative" data-testid="execution-preview" data-example={example ? "true" : "false"}>
      <div aria-hidden className="absolute -right-3 -top-3 hidden h-full w-[92%] rounded-2xl bg-accent-soft sm:block" />
      <div className="relative rounded-2xl border-2 border-ink bg-surface p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-lg border border-line-strong">
              <Box className="size-5" strokeWidth={1.75} aria-hidden />
            </span>
            <div>
              <p className="text-[15px] font-semibold text-ink">{agent}</p>
              <p className="font-mono text-[12px] text-ink-3">{subtitle}</p>
            </div>
          </div>
          <span className={cx("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] font-medium", status.tone === "ok" ? "bg-accent-soft text-accent-text" : status.tone === "bad" ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-2")}>
            <span className={cx("size-2 rounded-full", status.tone === "ok" ? "bg-accent-text" : status.tone === "bad" ? "bg-danger" : "bg-ink-3")} aria-hidden />
            {status.label}
          </span>
        </div>
        <ol className="mt-4 divide-y divide-line rounded-xl border border-line">
          {steps.map((s, i) => (
            <li key={i} className="flex items-center gap-3 px-3 py-3 sm:px-4">
              <StatusDot s={s.status} />
              <span className="min-w-0 flex-1 truncate font-mono text-[13.5px] font-medium text-ink">{s.name}</span>
              <span className="font-mono text-[12.5px] text-ink-3 tabular">{dur(s.durationMs)}</span>
              <span className={cx("hidden rounded px-2 py-0.5 text-[11.5px] font-medium min-[420px]:inline", s.status === "failed" ? "bg-danger-soft text-danger" : s.tag === "Tool call" ? "bg-info-soft text-info" : "bg-accent-soft text-accent-text")}>{s.tag}</span>
            </li>
          ))}
        </ol>
        {example && <figcaption className="mt-3 text-[12px] text-ink-3">Example execution, for illustration. Not data from a connected agent.</figcaption>}
      </div>
    </figure>
  );
}
