import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, Panel } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Roadmap" };

const PHASES = [
  {
    n: "01",
    title: "On-chain execution reconstruction",
    status: "In progress",
    shipped: [
      "Transaction reconstruction from transaction, receipt and logs",
      "Execution sequence in event emission order",
      "Asset-flow reconstruction and derived net balance changes",
      "V2, V3 and V4-style pool swap correlation with confidence and evidence",
      "Entity roles and wallet versus contract classification",
      "Wallet transfer scan with explicit block coverage, counterparties and token flows",
      "Saved investigations with notes, Markdown and JSON export",
      "Read-only JSON API",
    ],
    next: ["Larger signature registry", "Server-side history indexing to lift RPC range limits", "Shareable hosted reports"],
  },
  { n: "02", title: "Deeper wallet and execution intelligence", status: "Planned", next: ["Behavioural profiles", "Recurring interaction patterns", "Evidence-backed cluster analysis", "Annotations on events"] },
  { n: "03", title: "Connected execution infrastructure", status: "Planned", next: ["Execution trace ingestion API", "Developer SDK", "Metadata attachment", "Access control and versioning"] },
  {
    n: "04",
    title: "AI agent observability",
    status: "In progress",
    shipped: ["Agent workspace, open to everyone without an account (anonymous per-browser workspaces)", "OpenHands Cloud connection (experimental): execution reconstruction, tool-call tracing and evidence-backed findings"],
    next: ["Verification against live OpenHands accounts", "Bot protection (Cloudflare Turnstile, prepared)", "Free credits for investigations", "Self-hosted OpenHands, Goose and OpenClaw", "Agent-to-wallet attribution", "MCP-compatible integrations"],
  },
  { n: "05", title: "Advanced execution intelligence", status: "Planned", next: ["Anomaly detection", "Cross-run analysis", "Monitoring and alerting"] },
];

export default function RoadmapPage() {
  return (
    <>
      <PageHeader eyebrow="Roadmap" title="Roadmap" description="Infrastructure first. Features ship daily; only items under “Shipped” are available today." />
      <ol className="space-y-4">
        {PHASES.map((p) => (
          <li key={p.n} id={`phase-${p.n}`}>
            <Panel
              title={
                <span className="flex items-center gap-3">
                  <span className="font-mono text-[13px] text-ink-3">Phase {p.n}</span>
                  {p.title}
                </span>
              }
              actions={<Badge tone={p.status === "In progress" ? "accent" : "neutral"}>{p.status}</Badge>}
            >
              <div className="grid gap-5 md:grid-cols-2">
                {p.shipped && (
                  <div>
                    <h3 className="text-[13px] font-medium text-ink">Shipped</h3>
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] text-ink-2">
                      {p.shipped.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h3 className="text-[13px] font-medium text-ink">{p.shipped ? "Next" : "Scope"}</h3>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] text-ink-3">
                    {p.next.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </Panel>
          </li>
        ))}
      </ol>
    </>
  );
}
