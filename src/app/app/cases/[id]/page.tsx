import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Search } from "lucide-react";
import { ReportView } from "@/components/workspace/ReportView";
import { TruncatedHeading } from "@/components/workspace/TruncatedHeading";
import { CaseExpiry } from "@/components/workspace/CaseExpiry";
import { Card, ConfidenceText, SeverityBadge, When } from "@/components/workspace/ui";
import { cx } from "@/components/ui/cx";
import { currentWorkspace } from "@/lib/workspace/identity";
import { getCase } from "@/lib/discovery/cases";
import { FREE_CASE_RETENTION_HOURS } from "@/lib/discovery/caseRetention";
import { CONNECTORS } from "@/lib/discovery/connectors";
import type { Basis, CaseEdge, CaseNode, NodeKind, SourceStatus } from "@/lib/discovery/model";

export const metadata: Metadata = { title: "Agent investigation" };

/** Observed facts and inferences are labelled everywhere, with the same words. */
const BASIS: Record<Basis, { label: string; cls: string; help: string }> = {
  verified: { label: "Observed", cls: "bg-accent-soft text-accent-text", help: "Read directly from the source's own record." },
  derived: { label: "Derived", cls: "bg-surface-2 text-ink-2", help: "Computed from observed data." },
  inferred: { label: "Inferred", cls: "bg-warn-soft text-warn", help: "An interpretation or a third party's claim, with its evidence and confidence." },
  unavailable: { label: "Unavailable", cls: "bg-surface-2 text-ink-3", help: "Solace looked; the source did not provide it." },
};
const STATUS: Record<SourceStatus, { label: string; cls: string }> = {
  ok: { label: "Evidence", cls: "bg-accent-soft text-accent-text" },
  empty: { label: "Nothing found", cls: "bg-surface-2 text-ink-2" },
  unavailable: { label: "Unavailable", cls: "bg-warn-soft text-warn" },
  error: { label: "Error", cls: "bg-danger-soft text-danger" },
  skipped: { label: "Not consulted", cls: "bg-surface-2 text-ink-3" },
};
const KIND_LABEL: Record<NodeKind, string> = { agent: "Agents", identity: "Identities", wallet: "Wallets", execution: "Executions", environment: "Environments", tool: "Tools", transaction: "Transactions", outcome: "Outcomes", feed: "Feeds" };
const KIND_ORDER: NodeKind[] = ["agent", "identity", "wallet", "feed", "execution", "environment", "tool", "transaction", "outcome"];
const EDGE_LABEL: Record<CaseEdge["kind"], string> = { "has-identity": "has identity", "owned-by": "is owned by", controls: "uses wallet", ran: "ran", "ran-in": "ran in", "used-tool": "used", "handed-off-to": "handed off to", sent: "sent", produced: "ended with", publishes: "publishes", "claimed-by": "is claimed by", "recorded-in": "was recorded in" };

function BasisTag({ basis }: { basis: Basis }) {
  const b = BASIS[basis];
  return <span title={b.help} data-basis={basis} className={cx("rounded px-1.5 py-0.5 text-[11.5px] font-medium", b.cls)}>{b.label}</span>;
}

const connectorName = (id: string) => CONNECTORS.find((c) => c.id === id)?.name ?? id;
const isUrl = (s: string) => /^https:\/\//.test(s);

function Attrs({ n }: { n: CaseNode }) {
  const entries = Object.entries(n.attrs).filter(([, v]) => v !== null && v !== "");
  if (!entries.length) return null;
  return (
    <dl className="mt-1 grid gap-x-3 gap-y-0.5 text-[12.5px] sm:grid-cols-[max-content_1fr]">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0 font-mono text-ink-2 wrap-anywhere">{isUrl(String(v)) ? <a href={String(v)} target="_blank" rel="noopener noreferrer nofollow" className="text-accent-text hover:underline">{String(v)}</a> : String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The server's clock when the page is rendered (the countdown's starting point). */
const renderedAt = () => Date.now();

export default async function CasePage({ params }: PageProps<"/app/cases/[id]">) {
  const { id } = await params;
  const ws = await currentWorkspace();
  const c = ws ? await getCase(ws.id, id) : null;
  if (!c) notFound();
  const r = c.report;
  const nodes = new Map(r.nodes.map((n) => [n.id, n]));
  const name = (nid: string) => nodes.get(nid)?.label ?? nid;

  return (
    <>
      <Link href="/app/investigate" className="inline-flex min-h-11 items-center text-[13px] font-medium text-accent-text hover:underline">← Investigate an agent</Link>
      <div className="mb-6 mt-1 flex min-w-0 items-start gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-line-strong"><Search className="size-5" strokeWidth={1.75} aria-hidden /></span>
        <div className="min-w-0">
          <TruncatedHeading text={r.subject.label} className="text-[26px] leading-tight sm:text-[30px]" />
          <p className="mt-1 text-[13.5px] text-ink-2 wrap-anywhere">
            <span className="font-mono">{r.subject.input}</span> · investigated <When at={r.createdAt} />
          </p>
        </div>
      </div>

      <p className="mb-5 rounded-lg border border-line bg-surface-2 px-4 py-3 text-[13.5px] text-ink-2" data-testid="case-retention">
        <CaseExpiry expiresAt={c.expiresAt} now={renderedAt()} />.{" "}
        {c.expiresAt && <>On the free tier, saved investigations are kept for {FREE_CASE_RETENTION_HOURS} hours from creation, then deleted with everything stored for them.</>}
      </p>

      <Card title="Summary">
        <p className="text-[15px] text-ink" data-testid="case-summary">{r.summary}</p>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
          {(Object.keys(BASIS) as Basis[]).map((b) => (
            <span key={b} className="inline-flex items-center gap-1.5"><BasisTag basis={b} /> {BASIS[b].help}</span>
          ))}
        </p>
      </Card>

      <Card title={`Diagnosis (${r.findings.length})`} className="mt-5">
        {r.findings.length === 0 ? (
          <p className="text-[14px] text-ink-2">No problems were found in the evidence retrieved. That is not proof there were none: see the sources and limitations below.</p>
        ) : (
          <ul className="-my-2 divide-y divide-line" data-testid="case-findings">
            {r.findings.map((f) => (
              <li key={f.id} className="py-3" data-severity={f.severity}>
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={f.severity} />
                  <BasisTag basis={f.basis} />
                  <span className="text-[12.5px] text-ink-3"><ConfidenceText confidence={f.confidence} /></span>
                </div>
                <p className="mt-1.5 text-[14.5px] font-medium text-ink">{f.title}</p>
                <p className="mt-1 text-[13.5px] text-ink-2 wrap-anywhere">{f.detail}</p>
                {f.recommendation && <p className="mt-1 text-[13px] text-ink-2"><span className="font-medium text-ink">Suggested: </span>{f.recommendation}</p>}
                <p className="mt-1 text-[12px] text-ink-3 wrap-anywhere">Evidence: {f.evidence.map((e) => (isUrl(e) ? e : name(e))).join(" · ")}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Sources consulted" className="mt-5">
        <div className="-mx-4 -my-1 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-[680px] text-left text-[13.5px]" data-testid="case-sources">
            <thead className="border-b border-line text-[12.5px] text-ink-3">
              <tr><th className="px-5 py-2 font-medium">Source</th><th className="px-3 py-2 font-medium">Result</th><th className="px-5 py-2 font-medium">Detail</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.sources.map((s, i) => (
                <tr key={i} data-source={s.connector} data-status={s.status}>
                  <td className="px-5 py-2.5 align-top"><span className="font-medium text-ink">{s.label}</span><br /><span className="text-[12px] text-ink-3">{connectorName(s.connector)}</span><br /><span className="font-mono text-[11.5px] text-ink-3 wrap-anywhere">{s.target}</span></td>
                  <td className="px-3 py-2.5 align-top"><span className={cx("whitespace-nowrap rounded px-1.5 py-0.5 text-[11.5px] font-medium", STATUS[s.status].cls)}>{STATUS[s.status].label}</span></td>
                  <td className="px-5 py-2.5 align-top text-ink-2 wrap-anywhere">{s.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Agent, identity and execution graph" className="mt-5">
        <div className="grid gap-5 lg:grid-cols-2">
          <div data-testid="case-nodes">
            {KIND_ORDER.filter((k) => r.nodes.some((n) => n.kind === k)).map((k) => (
              <section key={k} className="mb-4">
                <h3 className="text-[12.5px] font-semibold uppercase tracking-wide text-ink-3">{KIND_LABEL[k]}</h3>
                <ul className="mt-1 space-y-2">
                  {r.nodes.filter((n) => n.kind === k).map((n) => (
                    <li key={n.id} className="rounded-md border border-line p-2.5" data-node-kind={n.kind}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-medium text-ink wrap-anywhere">{n.label}</span>
                        {[...new Set(n.provenance.map((p) => p.basis))].map((b) => <BasisTag key={b} basis={b} />)}
                      </div>
                      <Attrs n={n} />
                      {n.provenance.filter((p) => p.note).slice(0, 2).map((p, i) => <p key={i} className="mt-1 text-[12px] text-ink-3 wrap-anywhere">{p.note}</p>)}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <div>
            <h3 className="text-[12.5px] font-semibold uppercase tracking-wide text-ink-3">Relationships</h3>
            {r.edges.length === 0 ? <p className="mt-1 text-[13.5px] text-ink-2">None recorded.</p> : (
              <ul className="mt-1 space-y-2" data-testid="case-edges">
                {r.edges.map((e, i) => (
                  <li key={i} className="text-[13px] text-ink-2 wrap-anywhere" data-edge={e.kind} data-basis={e.provenance.basis}>
                    <span className="font-medium text-ink">{name(e.from)}</span> {EDGE_LABEL[e.kind]} <span className="font-medium text-ink">{name(e.to)}</span>{" "}
                    <BasisTag basis={e.provenance.basis} />
                    {e.provenance.confidence && <span className="ml-1 text-[12px] text-ink-3">({e.provenance.confidence} confidence)</span>}
                    <span className="block text-[12px] text-ink-3">{e.provenance.note ?? `Source: ${connectorName(e.provenance.source)} · ${e.provenance.ref}`}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <section className="mt-5" aria-labelledby="executions">
        <h2 id="executions" className="mb-3 text-[18px] font-semibold text-ink">Executions ({r.executions.length})</h2>
        {r.executions.length === 0 ? (
          <Card><p className="text-[14px] text-ink-2">No execution records were retrieved. See the sources above for what was consulted and why nothing came back.</p></Card>
        ) : (
          r.executions.map((e, i) => (
            <details key={e.key} open={i === 0} className="mb-4 rounded-lg border border-line bg-surface" data-testid="case-execution">
              <summary className="cursor-pointer px-4 py-3 text-[15px] font-medium text-ink">
                {e.report.conversation.title ?? e.key} <span className="text-[12.5px] font-normal text-ink-3">· {connectorName(e.source)} · {e.report.stats.toolCalls} operations, {e.report.stats.failures} failed</span>
              </summary>
              <div className="border-t border-line p-4"><ReportView report={e.report} /></div>
            </details>
          ))
        )}
      </section>

      <Card title="Limitations" className="mt-5">
        <ul className="list-disc space-y-1.5 pl-5 text-[13.5px] text-ink-2" data-testid="case-limitations">
          {r.limitations.map((l, i) => <li key={i}>{l}</li>)}
          <li>Each execution above lists its own limitations. Solace reports only what the sources it consulted returned; anything an agent did elsewhere is not visible here.</li>
        </ul>
      </Card>
    </>
  );
}
