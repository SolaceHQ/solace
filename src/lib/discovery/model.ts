/**
 * The canonical agent investigation model ("case"): one subject (an agent identifier or an imported
 * execution record), the evidence retrieved for it from every source Solace consulted, and the
 * diagnosis built from that evidence.
 *
 *   agent ──has-identity──► identity ──owned-by──► wallet ──sent──► transaction ──► outcome
 *     │
 *     └──ran──► execution ──ran-in──► environment
 *                  │──used-tool──► tool
 *                  │──handed-off──► agent
 *                  └──produced──► outcome
 *
 * Every node and edge carries provenance: which source, which reference (URL, RPC method, file), when it
 * was read, and its basis:
 *   verified    read directly from an authoritative source (a chain, the framework's own record);
 *   derived     computed from verified data (durations, concurrency, counts);
 *   inferred    an interpretation, with confidence and the evidence it rests on (a link a third party
 *               claims, a probable root cause);
 *   unavailable Solace looked and the source did not provide it.
 * Two agents are never merged because their names match: nodes are keyed by source and identifier.
 */
import type { AgentReport, Confidence, Severity } from "@/lib/agents/types";
import type { IdentifierKind } from "./identify";

export type Basis = "verified" | "derived" | "inferred" | "unavailable";

export interface Provenance {
  /** Connector id (see connectors.ts). */
  source: string;
  /** What was read: a URL, an RPC method and arguments, a file name. */
  ref: string;
  retrievedAt: string;
  basis: Basis;
  confidence?: Confidence;
  note?: string;
}

export type NodeKind = "agent" | "identity" | "wallet" | "execution" | "environment" | "tool" | "transaction" | "outcome" | "feed";
export interface CaseNode {
  /** Unique within the case: `<kind>:<source-scoped key>`. */
  id: string;
  kind: NodeKind;
  label: string;
  attrs: Record<string, string | number | boolean | null>;
  provenance: Provenance[];
}

export type EdgeKind = "has-identity" | "owned-by" | "controls" | "ran" | "ran-in" | "used-tool" | "handed-off-to" | "sent" | "produced" | "publishes" | "claimed-by" | "recorded-in";
export interface CaseEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  provenance: Provenance;
}

export type SourceStatus = "ok" | "empty" | "unavailable" | "error" | "skipped";
export interface SourceAttempt {
  connector: string;
  label: string;
  /** What was asked for. */
  target: string;
  status: SourceStatus;
  detail: string;
  records: number;
  retrievedAt: string;
}

export interface CaseExecution {
  /** Unique within the case. */
  key: string;
  source: string;
  report: AgentReport;
}

/** A diagnosis across all sources: each one points at the evidence it rests on. */
export interface CaseFinding {
  id: string;
  severity: Severity;
  basis: Exclude<Basis, "unavailable">;
  confidence: Confidence;
  title: string;
  detail: string;
  /** Execution keys, node ids or URLs the finding rests on. */
  evidence: string[];
  recommendation: string | null;
}

export interface AgentCase {
  schema: "solace.agent-case.v1";
  subject: { input: string; kind: IdentifierKind | "file"; label: string; canonical: string };
  summary: string;
  nodes: CaseNode[];
  edges: CaseEdge[];
  executions: CaseExecution[];
  findings: CaseFinding[];
  sources: SourceAttempt[];
  limitations: string[];
  createdAt: string;
}

/** Collects nodes, edges and source attempts while connectors run; deduplicates nodes by id. */
export class CaseBuilder {
  nodes = new Map<string, CaseNode>();
  edges: CaseEdge[] = [];
  sources: SourceAttempt[] = [];
  executions: CaseExecution[] = [];
  findings: CaseFinding[] = [];
  limitations: string[] = [];
  constructor(readonly now: string) {}

  node(n: CaseNode): string {
    const have = this.nodes.get(n.id);
    if (have) {
      Object.assign(have.attrs, Object.fromEntries(Object.entries(n.attrs).filter(([, v]) => v !== null)));
      have.provenance.push(...n.provenance);
    } else this.nodes.set(n.id, { ...n, attrs: { ...n.attrs }, provenance: [...n.provenance] });
    return n.id;
  }
  edge(from: string, to: string, kind: EdgeKind, provenance: Provenance) {
    if (!this.edges.some((e) => e.from === from && e.to === to && e.kind === kind)) this.edges.push({ from, to, kind, provenance });
  }
  source(a: Omit<SourceAttempt, "retrievedAt">) {
    this.sources.push({ ...a, retrievedAt: this.now });
  }
  finding(f: Omit<CaseFinding, "id">) {
    this.findings.push({ ...f, id: `cf-${this.findings.length + 1}` });
  }
  limit(s: string) {
    if (!this.limitations.includes(s)) this.limitations.push(s);
  }
}
