"use client";
import { useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpLeft, ChevronDown, ChevronRight } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import type { RelatedReport } from "@/lib/services/related";
import type { RelationshipType } from "@/lib/related/rules";
import type { TokenMeta } from "@/lib/reconstruct/types";
import { useApi } from "@/lib/client/useApi";
import { ConfidenceBadge, ProvenanceBadge, TimeAgo, TxHash } from "@/components/ui/data";
import { EmptyState, ErrorState, LoadingBlock, cx } from "@/components/ui/primitives";
import { RichText } from "./RichText";

const LABEL: Record<RelationshipType, string> = {
  "approval-enabled": "Approval that enabled a spend here",
  "approval-used": "Later use of an approval granted here",
  "pool-state-before": "Pool state dependency (earlier change)",
  "pool-state-after": "Pool state dependency (later change)",
  "possible-sandwich": "Possible sandwich",
  "lp-position": "Same liquidity position",
  "asset-inflow": "Previous inflow of an asset spent here",
  "asset-outflow": "Next outflow of an asset received here",
};

const GROUPS: { id: string; label: string; types: RelationshipType[] }[] = [
  { id: "all", label: "All", types: Object.keys(LABEL) as RelationshipType[] },
  { id: "approvals", label: "Approvals", types: ["approval-enabled", "approval-used"] },
  { id: "pools", label: "Pool state", types: ["pool-state-before", "pool-state-after", "possible-sandwich"] },
  { id: "positions", label: "Positions", types: ["lp-position"] },
  { id: "assets", label: "Asset flow", types: ["asset-inflow", "asset-outflow"] },
];

type Rel = RelatedReport["relationships"][number];

function distance(r: Rel, self: RelatedReport["at"]) {
  const d = r.at.block - self.block;
  if (d === 0) return r.at.position === self.position ? "same transaction" : `same block, position ${r.at.position}`;
  const n = Math.abs(d);
  return `${n.toLocaleString("en-US")} block${n === 1 ? "" : "s"} ${d < 0 ? "earlier" : "later"}`;
}

function Card({ r, report, network, tokens, onEvidence }: { r: Rel; report: RelatedReport; network: NetworkId; tokens: Record<string, TokenMeta>; onEvidence: (i: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-lg border border-line p-3" data-rel-type={r.type}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13px] font-medium text-ink">{LABEL[r.type]}</span>
        <ProvenanceBadge value={r.provenance} />
        <ConfidenceBadge value={r.confidence} />
        {r.verification && r.verification.outcome !== "unavailable" && (
          <span
            title={r.verification.detail}
            data-testid="archive-check"
            className={cx("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", r.verification.outcome === "consistent" ? "bg-accent-soft text-accent-text" : "bg-danger-soft text-danger")}
          >
            {r.verification.outcome === "consistent" ? "Archive state consistent" : "Archive state inconsistent"}
          </span>
        )}
      </div>
      <p className="mt-1.5 break-words text-[13px] leading-relaxed text-ink-2">
        <RichText text={r.summary} network={network} tokens={tokens} />
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-3">
        <TxHash hash={r.tx} network={network} copy={false} />
        <span className="tabular">{distance(r, report.at)}</span>
        {r.timestamp && <TimeAgo ts={r.timestamp} />}
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-0.5 font-medium text-ink-2 hover:text-ink">
          {open ? <ChevronDown className="size-3.5" strokeWidth={1.75} /> : <ChevronRight className="size-3.5" strokeWidth={1.75} />}
          Evidence
        </button>
      </div>
      {open && (
        <div className="animate-in mt-2 space-y-2 rounded-md bg-surface-2 p-2.5 text-[12.5px]">
          <p className="text-ink-2">{r.rationale}</p>
          <ul className="space-y-1">
            {r.evidence.map((e, i) => {
              const m = e.ref.match(/^log:(\d+)$/);
              const txRef = e.ref.match(/^tx:(0x[0-9a-fA-F]{64})$/)?.[1];
              return (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <span className={cx("rounded px-1.5 text-[11px] font-medium", e.side === "this" ? "bg-accent-soft text-accent-text" : "bg-surface text-ink-2")}>{e.side === "this" ? "This tx" : "Related tx"}</span>
                  {m && e.side === "this" ? (
                    <button onClick={() => onEvidence(Number(m[1]))} className="font-mono text-[12px] text-accent-text hover:underline">
                      log {m[1]}
                    </button>
                  ) : txRef ? (
                    // A transaction referenced only in the evidence (e.g. a sandwich back-run) is navigable too.
                    <span data-testid="evidence-tx-link">
                      <TxHash hash={txRef.toLowerCase()} network={network} copy={false} />
                    </span>
                  ) : (
                    <span className="font-mono text-[12px] text-ink-2">{m ? `log ${m[1]}` : e.ref.replace(/^tx:/, "").slice(0, 14)}</span>
                  )}
                  <span className="min-w-0 break-words text-ink-2">
                    <RichText text={e.note} network={network} tokens={tokens} />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </li>
  );
}

/** Related transactions and cross-transaction dependencies, loaded on demand. */
export function RelatedTransactions({ hash, network, tokens, onEvidence }: { hash: string; network: NetworkId; tokens: Record<string, TokenMeta>; onEvidence: (i: number) => void }) {
  const { data, error, loading, reload } = useApi<RelatedReport>(`/api/v1/tx/${hash}/related?network=${network}`);
  const [group, setGroup] = useState("all");
  const rels = useMemo(() => {
    const types = GROUPS.find((g) => g.id === group)!.types;
    return (data?.relationships ?? []).filter((r) => types.includes(r.type));
  }, [data, group]);

  if (error) return <ErrorState title="Related transactions unavailable" message={error.message} code={error.code} onRetry={reload} />;
  if (loading || !data)
    return (
      <div>
        <p className="mb-3 text-[13px] text-ink-3">Searching approvals, pool activity in neighbouring blocks, liquidity positions and asset movements…</p>
        <LoadingBlock rows={5} label="Finding related transactions" />
      </div>
    );

  const earlier = rels.filter((r) => r.direction === "before").sort((a, b) => b.at.block - a.at.block || b.at.position - a.at.position);
  const later = rels.filter((r) => r.direction === "after").sort((a, b) => a.at.block - b.at.block || a.at.position - b.at.position);
  const count = (types: RelationshipType[]) => data.relationships.filter((r) => types.includes(r.type)).length;

  return (
    <div data-testid="related">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {GROUPS.map((g) => (
          <button
            key={g.id}
            onClick={() => setGroup(g.id)}
            aria-pressed={group === g.id}
            className={cx("h-8 rounded-full border px-3 text-[13px]", group === g.id ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
          >
            {g.label} ({count(g.types)})
          </button>
        ))}
      </div>

      {data.relationships.length === 0 ? (
        <EmptyState title="No evidence-backed relationships found">
          Solace links transactions only through approvals, shared pool state, liquidity positions and asset movements visible in event logs. Nothing qualified within the searched ranges.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {(
            [
              ["Before this transaction", "Dependencies this transaction relied on", earlier, ArrowUpLeft],
              ["After this transaction", "Later transactions that relied on it", later, ArrowDownRight],
            ] as const
          ).map(([title, sub, list, Icon]) => (
            <section key={title} aria-label={title}>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                <Icon className="size-4 text-ink-3" strokeWidth={1.75} aria-hidden />
                {title} <span className="font-normal text-ink-3">({list.length})</span>
              </h3>
              <p className="mb-2 text-[12px] text-ink-3">{sub}</p>
              {list.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line p-3 text-[13px] text-ink-3">None found in the searched ranges.</p>
              ) : (
                <ul className="space-y-2">
                  {list.map((r) => (
                    <Card key={r.id} r={r} report={data} network={network} tokens={tokens} onEvidence={onEvidence} />
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}

      <details className="mt-5 rounded-lg border border-line p-3 text-[12.5px] text-ink-2">
        <summary className="cursor-pointer font-medium text-ink">Coverage and limitations</summary>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          <li>
            Pool activity checked in blocks {data.coverage.neighbourBlocks[0].toLocaleString("en-US")} to {data.coverage.neighbourBlocks[1].toLocaleString("en-US")}.
          </li>
          <li data-testid="related-coverage-depth">
            Approvals and asset movements searched up to {data.coverage.lookbackBlocks.toLocaleString("en-US")} blocks back and {data.coverage.lookaheadBlocks.toLocaleString("en-US")} ahead, nearest first. Liquidity positions use their own window, stated below when one applies.
          </li>
          <li>Timing or a shared address alone never creates a link here.</li>
          {data.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
