import type { Metadata } from "next";
import Link from "next/link";
import { Card, Empty, When, WsHeader } from "@/components/workspace/ui";
import { IdentifierForm, ImportForm } from "@/components/workspace/InvestigateForms";
import { currentWorkspace } from "@/lib/workspace/identity";
import { listCases, MAX_CASES_PER_WORKSPACE } from "@/lib/discovery/cases";
import { FREE_CASE_RETENTION_HOURS } from "@/lib/discovery/caseRetention";
import { CaseExpiry } from "@/components/workspace/CaseExpiry";
import { listConnectors, STATUS_LABEL, type ConnectorStatus } from "@/lib/discovery/connectors";
import { cx } from "@/components/ui/cx";
import { nomadEnabled } from "@/lib/discovery/nomadFlag";

export const metadata: Metadata = { title: "Investigate an agent" };
// The identifier investigation (a server action on this page, lib/discovery/actions) has a 50 s budget;
// 60 s leaves room to store the case and respond. Valid on Vercel Hobby with or without Fluid compute.
export const maxDuration = 60;

const STATUS_CLS: Record<ConnectorStatus, string> = {
  available: "bg-accent-soft text-accent-text",
  experimental: "bg-warn-soft text-warn",
  planned: "bg-surface-2 text-ink-3",
};

/** Real public identifiers, for trying it out. Labelled as examples; what they return is live data. */
const EXAMPLES = [
  { q: "nomad:nomad-ai", what: "Nomad AI: a public trading agent, through what Nomad publishes about it" },
  { q: "erc8004:26287", what: "An ERC-8004 agent identity on Robinhood Chain" },
  { q: "0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", what: "A wallet Nomad says Nomad AI trades from" },
];
/** Shown only with the experimental Nomad connector enabled. */
const NOMAD_EXAMPLE = { q: "nomad:agent:5", what: "A Nomad agent token, its wallet (linked by inference) and the operations sent from it (experimental)" };
const examples = () => (nomadEnabled() ? [...EXAMPLES.slice(0, 2), NOMAD_EXAMPLE, ...EXAMPLES.slice(2)] : EXAMPLES);

/** The server's clock when the page is rendered (the countdowns' starting point). */
const renderedAt = () => Date.now();

export default async function InvestigatePage({ searchParams }: PageProps<"/app/investigate">) {
  const sp = await searchParams;
  const initial = typeof sp.q === "string" ? sp.q.slice(0, 300) : "";
  const ws = await currentWorkspace();
  const cases = ws ? await listCases(ws.id) : [];
  return (
    <>
      <WsHeader
        title="Investigate an agent"
        description="Give Solace an agent identifier or an execution record. It retrieves the evidence it can reach, reconstructs what the agent did, and reports what it found, with every claim traced to its source."
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="From an identifier">
          <IdentifierForm initial={initial} />
          <div className="mt-4 border-t border-line pt-3">
            <p className="text-[12.5px] font-medium text-ink-3">Examples (real public identifiers; results are live)</p>
            <ul className="mt-1.5 space-y-1.5">
              {examples().map((e) => (
                <li key={e.q} className="text-[13px] text-ink-2">
                  <Link href={`/app/investigate?q=${encodeURIComponent(e.q)}`} className="font-mono text-accent-text hover:underline wrap-anywhere">{e.q}</Link> · {e.what}
                </li>
              ))}
            </ul>
          </div>
        </Card>
        <Card title="From an execution record">
          <ImportForm />
          <ul className="mt-4 list-disc space-y-1 border-t border-line pl-5 pt-3 text-[13px] text-ink-2">
            <li>OpenTelemetry traces (OTLP/JSON) with OpenInference or GenAI attributes: LangChain, LangGraph, OpenAI Agents and other instrumented frameworks</li>
            <li>OpenAI Agents SDK trace exports</li>
            <li>OpenHands conversation events</li>
          </ul>
        </Card>
      </div>

      <Card title="Your investigations" className="mt-5">
        <p className="mb-3 text-[13px] text-ink-2" data-testid="retention-notice">
          Free tier: each investigation is saved for {FREE_CASE_RETENTION_HOURS} hours after it completes, then deleted automatically with everything
          stored for it. A workspace holds up to {MAX_CASES_PER_WORKSPACE} saved investigations at a time.
        </p>
        {cases.length === 0 ? (
          <Empty title="No agent investigations yet">Investigations you start here are listed here, in this browser&apos;s workspace.</Empty>
        ) : (
          <ul className="-my-2 divide-y divide-line" data-testid="cases-list">
            {cases.map((c) => (
              <li key={c.id} className="py-3">
                <Link href={`/app/cases/${c.id}`} className="text-[14.5px] font-medium text-ink hover:text-accent-text hover:underline wrap-anywhere">{c.subject}</Link>
                <p className="mt-0.5 text-[13px] text-ink-2">{c.summary}</p>
                <p className="mt-0.5 text-[12px] text-ink-3"><When at={c.createdAt} /> · <CaseExpiry expiresAt={c.expiresAt} now={renderedAt()} compact /></p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Sources" className="mt-5" id="sources">
        <p className="mb-3 text-[13.5px] text-ink-2">Frameworks and platforms are sources of evidence. Each says what it can show; planned ones are not built yet.</p>
        <div className="-mx-4 -my-1 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-[720px] text-left text-[13.5px]" data-testid="connectors-table">
            <thead className="border-b border-line text-[12.5px] text-ink-3">
              <tr><th className="px-5 py-2 font-medium">Source</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium">You give</th><th className="px-5 py-2 font-medium">Evidence</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {listConnectors().map((c) => (
                <tr key={c.id} data-connector={c.id} data-status={c.status}>
                  <td className="px-5 py-2.5 font-medium text-ink">{c.name}</td>
                  <td className="px-3 py-2.5"><span className={cx("rounded px-1.5 py-0.5 text-[11.5px] font-medium", STATUS_CLS[c.status])}>{STATUS_LABEL[c.status]}</span></td>
                  <td className="px-3 py-2.5 text-ink-2">{c.accepts}</td>
                  <td className="px-5 py-2.5 text-ink-2">{c.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
