import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import type { Confidence, Severity } from "@/lib/agents/types";
import type { AgentStatus, InvestigationStatus } from "@/lib/workspace/service";

/** Server-rendered UI pieces for the workspace (no client JavaScript needed). */

export function WsHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="text-[13px] font-medium text-accent-text">{eyebrow}</p>}
        <h1 className="mt-1 text-[30px] font-semibold leading-tight tracking-[-0.035em] text-ink sm:text-[36px]">{title}</h1>
        {description && <p className="mt-2 max-w-[640px] text-[15px] leading-relaxed text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, action, children, className, id }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    // min-w-0: a card in a grid or flex layout may shrink below its content, so long names truncate or wrap inside it.
    <section id={id} className={cx("min-w-0 rounded-xl border border-line bg-surface", className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
          {title && <h2 className="text-[15px] font-semibold text-ink">{title}</h2>}
          {action}
        </header>
      )}
      <div className="px-4 py-4 sm:px-5">{children}</div>
    </section>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center">
      <p className="text-[14.5px] font-medium text-ink">{title}</p>
      {children && <div className="mx-auto mt-1.5 max-w-[460px] text-[13.5px] text-ink-3">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export const buttonClass = {
  primary: "inline-flex h-10 items-center justify-center gap-2 rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover disabled:opacity-60",
  secondary: "inline-flex h-10 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink hover:bg-surface-2 disabled:opacity-60",
  danger: "inline-flex h-10 items-center justify-center gap-2 rounded-md border border-danger/40 bg-surface px-4 text-[14px] font-medium text-danger hover:bg-danger-soft",
};

export function LinkButton({ href, children, variant = "primary" }: { href: string; children: ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <Link href={href} className={buttonClass[variant]}>
      {children}
    </Link>
  );
}

const SEVERITY: Record<Severity, string> = { high: "bg-danger-soft text-danger", medium: "bg-warn-soft text-warn", low: "bg-info-soft text-info" };

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={cx("inline-flex h-6 items-center rounded px-2 text-[12px] font-medium capitalize", SEVERITY[severity])}>{severity}</span>;
}

export function ConfidenceText({ confidence }: { confidence: Confidence }) {
  return <span className="text-[12.5px] text-ink-3">{confidence} confidence</span>;
}

const AGENT: Record<AgentStatus, [string, string]> = {
  connected: ["Connected", "bg-accent-soft text-accent-text"],
  pending: ["Not verified", "bg-surface-2 text-ink-2"],
  failed: ["Connection failed", "bg-danger-soft text-danger"],
};

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const [label, cls] = AGENT[status];
  return (
    <span className={cx("inline-flex h-6 items-center gap-1.5 rounded px-2 text-[12px] font-medium", cls)} data-agent-status={status}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {label}
    </span>
  );
}

export function InvestigationStatusBadge({ status, executionStatus }: { status: InvestigationStatus; executionStatus: string | null }) {
  if (status === "failed") return <span className="inline-flex h-6 items-center rounded bg-danger-soft px-2 text-[12px] font-medium text-danger">Could not investigate</span>;
  return <span className="inline-flex h-6 items-center rounded bg-surface-2 px-2 text-[12px] font-medium text-ink-2">{executionStatus ? `Execution: ${executionStatus}` : "Execution status unknown"}</span>;
}

const fmt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** Absolute UTC time (server-rendered, so no client clock or hydration differences). */
export function When({ at }: { at: string | null }) {
  if (!at) return <span className="text-ink-3">Unknown</span>;
  return (
    <time dateTime={at} title={at}>
      {fmt.format(new Date(at))} UTC
    </time>
  );
}

export function duration(ms: number | null): string {
  if (ms === null) return "n/a";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  return `${m} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function Metric({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 sm:p-5">
      <p className="text-[13px] text-ink-3">{label}</p>
      <p className="mt-1 text-[30px] font-semibold tabular-nums tracking-[-0.03em] text-ink">{value.toLocaleString("en-US")}</p>
      {hint && <p className="mt-0.5 text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-[14px] text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

export function FormNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-md border border-accent-ring bg-accent-soft px-3 py-2.5 text-[14px] text-accent-text">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

/**
 * Analysis text with `backticked` commands and paths shown as inline code. The text is rendered as
 * React text nodes (never as HTML), so event content inside it cannot inject markup.
 */
export function Prose({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.length > 2 && p.startsWith("`") && p.endsWith("`") ? (
          <code key={i} className="rounded bg-surface-2 px-1 py-px font-mono text-[0.92em] text-ink">
            {p.slice(1, -1)}
          </code>
        ) : (
          p
        ),
      )}
    </>
  );
}
