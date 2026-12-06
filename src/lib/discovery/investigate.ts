import "server-only";
import type { NetworkId } from "@/config/chains";
import { NETWORKS } from "@/config/chains";
import { buildReport, type NormalizedRun } from "@/lib/agents/normalized";
import type { AgentReport, Confidence } from "@/lib/agents/types";
import { importExecutionFile, IMPORT_FORMAT_LABEL } from "@/lib/agents/importFile";
import type { Hex } from "@/lib/reconstruct/types";
import { isDataSourceError } from "@/lib/chain/errors";
import { identify, type Identifier } from "./identify";
import { claimsAbout, directoryById, type DirectoryEntry } from "./directory";
import { CaseBuilder, type AgentCase, type Provenance } from "./model";
import { identityHistory, resolveErc8004, type Erc8004Result, type IdentityTransfer } from "./sources/erc8004";
import { readFeed, type FeedResult } from "./sources/feed";
import { onchainRun, txEvidence, walletEvidence, type OnchainEvidence } from "./sources/onchain";
import type { TxReconstruction } from "@/lib/reconstruct/types";

/**
 * Investigation from an identifier or an execution record: resolve it, retrieve evidence from every
 * source that applies, normalise each execution into the shared model, run the diagnostics, and connect
 * everything in one graph with provenance. A source that fails or has nothing is recorded as such and
 * the investigation continues with the rest. Nothing is invented to fill a gap.
 */
export interface Deps {
  walletEvidence: (network: NetworkId, address: Hex) => Promise<OnchainEvidence>;
  txEvidence: (network: NetworkId, hash: Hex) => Promise<OnchainEvidence>;
  resolveErc8004: (network: NetworkId, registry: string, agentId: string) => Promise<Erc8004Result>;
  identityHistory: (network: NetworkId, registry: string, agentId: string) => Promise<IdentityTransfer[]>;
  readFeed: (url: string) => Promise<FeedResult>;
  /** Executions already in the user's workspace with this reference (SDK runs, OpenHands conversations). */
  workspaceRuns: (workspaceId: string, ref: string) => Promise<{ source: string; report: AgentReport; ref: string }[]>;
}

/** At most this many wallets are scanned per investigation (bounded load on the public RPC). */
export const MAX_WALLETS = 2;

const RPC = (network: NetworkId) => `${NETWORKS[network].name} public RPC`;
const prov = (b: CaseBuilder, source: string, ref: string, basis: Provenance["basis"], extra: Partial<Provenance> = {}): Provenance => ({ source, ref, retrievedAt: b.now, basis, ...extra });
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const errText = (e: unknown) => (isDataSourceError(e) || e instanceof Error ? e.message : "The source could not be read.");

// ------------------------------------------------------------------ executions into the graph

function addExecution(b: CaseBuilder, source: string, run: NormalizedRun, p: Provenance, agentNode?: string): AgentReport {
  const report = buildReport(run);
  const key = `${source}:${run.conversation.id}`;
  b.executions.push({ key, source, report });
  const exec = b.node({
    id: `execution:${key}`,
    kind: "execution",
    label: report.conversation.title ?? `${source} ${run.conversation.id.slice(0, 12)}`,
    attrs: { framework: report.framework, status: report.conversation.executionStatus, events: report.stats.events, toolCalls: report.stats.toolCalls, failures: report.stats.failures, startedAt: report.conversation.createdAt, endedAt: report.conversation.updatedAt },
    provenance: [p],
  });
  const derived = { ...p, basis: "derived" as const };
  const outcome = b.node({ id: `outcome:${key}`, kind: "outcome", label: report.outcome?.text ?? "Outcome unknown", attrs: { status: report.outcome?.status ?? "unknown" }, provenance: [derived] });
  b.edge(exec, outcome, "produced", derived);
  // Agents in the record, scoped to this execution: the same name elsewhere is a different node.
  const agents = new Map<string, string>();
  for (const name of run.graph?.agents ?? []) {
    const id = b.node({ id: `agent:${key}:${name}`, kind: "agent", label: name, attrs: { recordedName: name, scope: `this ${source} record` }, provenance: [p] });
    agents.set(name, id);
    b.edge(id, exec, "ran", p);
  }
  if (agentNode) b.edge(agentNode, exec, "ran", p);
  for (const h of run.graph?.handoffs ?? []) {
    const from = h.from ? agents.get(h.from) : undefined;
    const to = h.to ? agents.get(h.to) : undefined;
    if (from && to) b.edge(from, to, "handed-off-to", p);
  }
  if (run.graph?.service || run.graph?.instrumentation?.length) {
    const env = b.node({ id: `environment:${key}`, kind: "environment", label: run.graph.service ?? "instrumented process", attrs: { service: run.graph.service ?? null, instrumentation: run.graph.instrumentation?.join(", ") ?? null }, provenance: [p] });
    b.edge(exec, env, "ran-in", p);
  }
  const tools = new Map<string, { calls: number; failed: number; actors: Set<string> }>();
  for (const s of run.steps) {
    const t = tools.get(s.tool) ?? { calls: 0, failed: 0, actors: new Set<string>() };
    t.calls++;
    if (s.status === "failed" || s.status === "rejected") t.failed++;
    if (s.actor) t.actors.add(s.actor);
    tools.set(s.tool, t);
  }
  for (const [name, t] of tools) {
    if (source === "robinhood-chain") continue; // transactions are their own nodes
    const id = b.node({ id: `tool:${key}:${name}`, kind: "tool", label: name, attrs: { calls: t.calls, failed: t.failed }, provenance: [derived] });
    b.edge(exec, id, "used-tool", derived);
    for (const a of t.actors) if (agents.has(a)) b.edge(agents.get(a)!, id, "used-tool", derived);
  }
  // Lift the execution's own findings to the case, with their basis and confidence intact.
  for (const f of report.findings) {
    if (f.severity === "low" && f.rule !== "run-ended-with-error") continue;
    // A single reverted transaction is already reported from its receipt; lift only repeated patterns.
    if (source === "robinhood-chain" && f.steps.length < 2) continue;
    b.finding({
      severity: f.severity,
      basis: f.basis === "recorded" ? "verified" : "inferred",
      confidence: f.confidence,
      title: `${report.conversation.title ?? "Execution"}: ${f.title}`,
      detail: f.detail,
      evidence: [`execution:${key}`, ...f.events.slice(0, 5)],
      recommendation: f.recommendation,
    });
  }
  return report;
}

// ------------------------------------------------------------------ sources

async function walletIntoCase(b: CaseBuilder, deps: Deps, network: NetworkId, address: string, why: string) {
  const walletId = b.node({ id: `wallet:${network}:${address}`, kind: "wallet", label: shortAddr(address), attrs: { address, network }, provenance: [prov(b, "robinhood-chain", `${RPC(network)} · ${address}`, "verified")] });
  try {
    const ev = await deps.walletEvidence(network, address as Hex);
    const w = ev.wallet!;
    b.node({ id: walletId, kind: "wallet", label: shortAddr(address), attrs: { kind: w.kind, nonce: w.nonce, balanceWei: w.balanceWei, transfersInRange: w.totals.transfers, scanFromBlock: w.scan.fromBlock, scanToBlock: w.scan.toBlock }, provenance: [] });
    b.source({ connector: "robinhood-chain", label: `Wallet scan (${why})`, target: address, status: w.transfers.length ? "ok" : "empty", detail: w.transfers.length ? `${w.totals.transfers} token transfers in blocks ${w.scan.fromBlock}–${w.scan.toBlock}; ${ev.txs.length} transactions reconstructed.` : `No token transfers in blocks ${w.scan.fromBlock}–${w.scan.toBlock}. The nonce shows ${w.nonce ?? "an unknown number of"} transactions sent in total.`, records: w.transfers.length });
    const ix = ev.index ?? null;
    if (ix)
      b.source({ connector: "robinhood-chain", label: `Explorer transaction index (${why})`, target: address, status: !ix.available ? "error" : ix.listed ? "ok" : "empty", detail: ix.available ? `${ix.source} listed ${ix.listed} transactions${ix.more ? " (first page; more exist)" : ""}, ${ix.sentListed} sent by the wallet. Each one used was re-read from the RPC.` : `${ix.source}: ${ix.reason} Fell back to the RPC scan.`, records: ix.listed });
    for (const f of ev.failed) b.limit(`Transaction ${f.hash} could not be reconstructed: ${f.reason}`);
    txsIntoCase(b, network, ev);
    const run = onchainRun(network, address, ev.txs, w, b.now, ix);
    if (run) addExecution(b, "robinhood-chain", run, prov(b, "robinhood-chain", `${RPC(network)} · wallet ${address}`, "verified"));
    if (w.nonce !== null && w.nonce > 0 && !(ix?.available && ix.sentListed > 0) && ev.txs.filter((t) => t.from.toLowerCase() === address).length === 0)
      b.finding({ severity: "low", basis: "derived", confidence: "high", title: `Sent transactions of ${shortAddr(address)} are not visible in the scanned range`, detail: `The wallet's nonce is ${w.nonce} (transactions sent, ever), but none of them moved a token within blocks ${w.scan.fromBlock}–${w.scan.toBlock}. Older activity, and transactions that moved no token (including reverted ones), are not found by the public RPC scan.`, evidence: [walletId], recommendation: "Investigate a specific transaction hash, or enable the optional indexed history provider for full history." });
    return walletId;
  } catch (e) {
    b.source({ connector: "robinhood-chain", label: `Wallet scan (${why})`, target: address, status: "error", detail: errText(e), records: 0 });
    return walletId;
  }
}

function txsIntoCase(b: CaseBuilder, network: NetworkId, ev: OnchainEvidence) {
  for (const tx of ev.txs) {
    const p = prov(b, "robinhood-chain", `${RPC(network)} · eth_getTransactionReceipt ${tx.hash}`, "verified");
    const id = b.node({ id: `transaction:${network}:${tx.hash}`, kind: "transaction", label: `${tx.call.match?.name ?? "transaction"} ${shortAddr(tx.hash)}`, attrs: { hash: tx.hash, status: tx.status, block: tx.block.number, time: tx.block.timestamp ? new Date(tx.block.timestamp * 1000).toISOString() : null, from: tx.from, to: tx.to, method: tx.call.match?.name ?? null, interpretation: tx.interpretations[0]?.summary ?? null }, provenance: [p] });
    const sender = b.node({ id: `wallet:${network}:${tx.from.toLowerCase()}`, kind: "wallet", label: shortAddr(tx.from), attrs: { address: tx.from.toLowerCase(), network }, provenance: [p] });
    b.edge(sender, id, "sent", p);
    if (tx.status === "reverted")
      b.finding({ severity: "medium", basis: "verified", confidence: "high", title: `Transaction ${shortAddr(tx.hash)} reverted`, detail: `Sent by ${tx.from} to ${tx.to ?? "a new contract"} in block ${tx.block.number}; its receipt has status 0, so it changed nothing except paying the fee. ${tx.interpretations.find((i) => i.type === "failed-execution")?.summary ?? ""}`.trim(), evidence: [id], recommendation: "Check the call's inputs, allowances and slippage limits against the contract's revert conditions." });
  }
}

async function identityIntoCase(b: CaseBuilder, deps: Deps, network: NetworkId, registry: string, agentId: string): Promise<{ id: string; owner: string | null; agentWallet: string | null; name: string | null }> {
  const ref = `eip155:${NETWORKS[network].chainId}:${registry}:${agentId}`;
  const id = `identity:${ref}`;
  let r: Erc8004Result;
  try {
    r = await deps.resolveErc8004(network, registry, agentId);
  } catch (e) {
    b.source({ connector: "erc8004", label: "ERC-8004 identity registry", target: ref, status: "error", detail: errText(e), records: 0 });
    b.node({ id, kind: "identity", label: `ERC-8004 #${agentId}`, attrs: { agentId, registry, network }, provenance: [prov(b, "erc8004", ref, "unavailable")] });
    return { id, owner: null, agentWallet: null, name: null };
  }
  if (!r.ok) {
    b.source({ connector: "erc8004", label: "ERC-8004 identity registry", target: ref, status: r.reason === "error" ? "error" : "empty", detail: r.detail, records: 0 });
    b.node({ id, kind: "identity", label: `ERC-8004 #${agentId}`, attrs: { agentId, registry, network, found: false }, provenance: [prov(b, "erc8004", ref, "unavailable", { note: r.detail })] });
    return { id, owner: null, agentWallet: null, name: null };
  }
  const p = prov(b, "erc8004", `${RPC(network)} · ownerOf/tokenURI(${agentId}) on ${registry}`, "verified");
  const reg = r.registration;
  b.node({ id, kind: "identity", label: `ERC-8004 #${agentId}${reg?.name ? ` (${reg.name})` : ""}`, attrs: { agentId, registry, network, owner: r.owner, registeredName: reg?.name ?? null, description: reg?.description ?? null, active: reg?.active ?? null, services: reg?.services.map((s) => `${s.name}: ${s.endpoint}`).join(" · ") || null, tags: reg?.tags.join(", ") || null, registrationFile: r.uri, agentWallet: r.agentWallet }, provenance: [p] });
  const owner = b.node({ id: `wallet:${network}:${r.owner}`, kind: "wallet", label: shortAddr(r.owner), attrs: { address: r.owner, network }, provenance: [p] });
  b.edge(id, owner, "owned-by", p);
  if (r.agentWallet && r.agentWallet !== r.owner) {
    const aw = b.node({ id: `wallet:${network}:${r.agentWallet}`, kind: "wallet", label: shortAddr(r.agentWallet), attrs: { address: r.agentWallet, network }, provenance: [p] });
    b.edge(id, aw, "controls", p);
  }
  b.source({ connector: "erc8004", label: "ERC-8004 identity registry", target: ref, status: "ok", detail: `Owned by ${r.owner}.${reg ? ` Registration file names it "${reg.name ?? "(no name)"}".` : ""}${r.registrationNote ? ` ${r.registrationNote}` : ""}`, records: 1 });
  if (r.registrationNote) b.limit(`ERC-8004 #${agentId}: ${r.registrationNote}`);
  await identityHistoryIntoCase(b, deps, network, registry, agentId, id);
  return { id, owner: r.owner, agentWallet: r.agentWallet, name: reg?.name ?? null };
}

/** The identity's registration and transfers, from the registry's events; their transactions reconstructed. */
async function identityHistoryIntoCase(b: CaseBuilder, deps: Deps, network: NetworkId, registry: string, agentId: string, identityNode: string) {
  let history: IdentityTransfer[];
  try {
    history = await deps.identityHistory(network, registry, agentId);
  } catch (e) {
    b.source({ connector: "erc8004", label: "Identity history (registry events)", target: `#${agentId}`, status: "error", detail: errText(e), records: 0 });
    return;
  }
  b.source({ connector: "erc8004", label: "Identity history (registry events)", target: `#${agentId}`, status: history.length ? "ok" : "empty", detail: history.length ? history.map((h) => `${h.kind} in block ${h.block} (to ${h.to})`).join("; ") : "No Transfer events for this identity.", records: history.length });
  const txs: TxReconstruction[] = [];
  for (const h of history.slice(0, 3)) {
    try {
      const ev = await deps.txEvidence(network, h.txHash as Hex);
      txs.push(...ev.txs);
      txsIntoCase(b, network, ev);
      b.edge(identityNode, `transaction:${network}:${h.txHash}`, "recorded-in", prov(b, "erc8004", `${RPC(network)} · eth_getLogs Transfer(tokenId ${agentId}) on ${registry}`, "verified", { note: h.kind === "registered" ? "The identity was registered (minted) in this transaction." : "The identity was transferred in this transaction." }));
    } catch (e) {
      b.limit(`Identity transaction ${h.txHash} could not be reconstructed: ${errText(e)}`);
    }
  }
  const run = onchainRun(network, null, txs, null, b.now);
  if (run) {
    run.conversation.title = `ERC-8004 #${agentId}: registration and transfers`;
    run.limitations.push("These are the identity's own transactions (registration and transfers) from the registry's events, not the agent's work.");
    addExecution(b, "robinhood-chain", { ...run, conversation: { ...run.conversation, id: `identity-${agentId}` } }, prov(b, "erc8004", `${RPC(network)} · registry events`, "verified"));
  }
}

/** A directory entry's claims, each with its citation. Claims are inferred links, never verified ones. */
function claimProv(b: CaseBuilder, source: string, note: string, confidence: Confidence = "medium") {
  return prov(b, "directory", source, "inferred", { confidence, note });
}

async function directoryIntoCase(b: CaseBuilder, deps: Deps, entry: DirectoryEntry, network: NetworkId) {
  const agent = b.node({ id: `agent:directory:${entry.id}`, kind: "agent", label: entry.name, attrs: { platform: entry.platform, platformUrl: entry.platformUrl, description: entry.description }, provenance: [prov(b, "directory", entry.claims[0]?.source ?? entry.platformUrl, "inferred", { confidence: "medium", note: `As described by ${entry.platform}'s own public page.` })] });
  b.source({ connector: "directory", label: "Public agent directory", target: entry.ref, status: "ok", detail: `${entry.claims.length} links published by ${entry.platform}, each cited.`, records: entry.claims.length });
  const walletClaims = entry.claims.filter((c) => c.kind === "wallet");
  for (const c of entry.claims) {
    const note = `${entry.platform} states this on ${c.source} (read ${c.readOn}). Not independently verified.`;
    if (c.kind === "wallet") b.edge(agent, b.node({ id: `wallet:${network}:${c.value}`, kind: "wallet", label: `${shortAddr(c.value)} · ${c.label}`, attrs: { address: c.value, network }, provenance: [claimProv(b, c.source, note)] }), "controls", claimProv(b, c.source, note));
    if (c.kind === "profile") b.limit(`${c.label} (${c.value}) is listed by ${entry.platform} but Solace does not read that platform yet.`);
  }
  for (const c of entry.claims.filter((x) => x.kind === "erc8004")) {
    const ident = await identityIntoCase(b, deps, network, "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432", c.value);
    b.edge(agent, ident.id, "has-identity", claimProv(b, c.source, `${entry.platform} states this on ${c.source} (read ${c.readOn}).`));
    if (ident.owner) {
      const consistent = walletClaims.some((w) => w.value === ident.owner);
      b.finding(
        consistent
          ? { severity: "low", basis: "derived", confidence: "high", title: `The claimed identity and the claimed wallet agree on-chain`, detail: `${entry.platform} says ${entry.name} is ERC-8004 agent #${c.value} and uses wallet ${ident.owner}. The registry confirms #${c.value} is owned by ${ident.owner}. This shows the two claims are consistent; it does not prove who operates the wallet.`, evidence: [ident.id, `wallet:${network}:${ident.owner}`, c.source], recommendation: null }
          : { severity: "medium", basis: "derived", confidence: "high", title: `The claimed identity is owned by a wallet ${entry.platform} does not list`, detail: `ERC-8004 agent #${c.value} is owned by ${ident.owner}, which is not among the wallets ${entry.platform} publishes for ${entry.name}.`, evidence: [ident.id, c.source], recommendation: "Treat the link between this agent and the identity as unconfirmed." },
      );
    }
    if (ident.name && ident.name.toLowerCase() !== entry.name.toLowerCase())
      b.limit(`The identity's registration file names the agent "${ident.name}", while ${entry.platform} calls it "${entry.name}". Solace does not use names to decide identity; the link rests on the cited claim and on-chain ownership.`);
  }
  for (const c of walletClaims.slice(0, MAX_WALLETS)) await walletIntoCase(b, deps, network, c.value, `claimed by ${entry.platform}`);
  if (walletClaims.length > MAX_WALLETS) b.limit(`${walletClaims.length - MAX_WALLETS} further claimed wallets were not scanned (at most ${MAX_WALLETS} per investigation).`);
  for (const c of entry.claims.filter((x) => x.kind === "feed")) {
    const feed = b.node({ id: `feed:${c.value}`, kind: "feed", label: c.label, attrs: { url: c.value }, provenance: [claimProv(b, c.source, `${entry.platform} links this feed on ${c.source}.`)] });
    b.edge(agent, feed, "publishes", claimProv(b, c.source, `Linked on ${c.source}.`));
    const r = await deps.readFeed(c.value);
    if (!r.ok) {
      b.source({ connector: "public-feed", label: c.label, target: c.value, status: "unavailable", detail: r.detail, records: 0 });
      continue;
    }
    b.source({ connector: "public-feed", label: c.label, target: c.value, status: r.lines.length ? "ok" : "empty", detail: `${r.lines.length} lines (self-reported by the agent).`, records: r.lines.length });
    if (r.lines.length) addExecution(b, "public-feed", feedRun(entry, c.value, r.lines, r.fetchedAt), prov(b, "public-feed", c.value, "verified", { note: "Verified that the feed says this; what it says is the agent's own account." }), agent);
  }
}

function feedRun(entry: DirectoryEntry, url: string, lines: string[], fetchedAt: string): NormalizedRun {
  return {
    framework: "public-feed",
    conversation: { id: url, title: `${entry.name}: latest published run`, executionStatus: null, model: null, repository: null, createdAt: null, updatedAt: null, agent: entry.name },
    steps: [],
    notes: lines.map((text, i) => ({ type: "message", id: `line-${i + 1}`, seq: i, at: null, role: "agent (self-reported)", text, eventId: `line-${i + 1}` })),
    eventCount: lines.length,
    unknownEventKinds: [],
    limitations: [
      "These lines are the agent's own account of its latest run, as published in its feed. Solace verified that the feed says this, not that it happened.",
      "The feed has no timestamps and holds only the latest run, so these lines cannot be matched to specific transactions.",
      "The lines are plain text: no tool calls, statuses or errors are recorded as fields, so no failure findings are derived from them.",
    ],
    profile: { isShellStep: () => false, isRunError: () => false, isFailedStatus: () => false, hasEnded: () => false, runNoun: "run" },
    fetchedAt,
  };
}

// ------------------------------------------------------------------ entry points

function finish(b: CaseBuilder, subject: AgentCase["subject"]): AgentCase {
  const sev = { high: 0, medium: 1, low: 2 };
  b.findings.sort((x, y) => sev[x.severity] - sev[y.severity]);
  const ok = b.sources.filter((s) => s.status === "ok").length;
  const failures = b.executions.reduce((n, e) => n + e.report.stats.failures, 0);
  const steps = b.executions.reduce((n, e) => n + e.report.stats.toolCalls, 0);
  const top = b.findings.find((f) => f.severity !== "low");
  const summary = !b.executions.length && !ok
    ? `Solace consulted ${b.sources.length} source${b.sources.length === 1 ? "" : "s"} and retrieved no execution evidence for this subject.`
    : `Solace consulted ${b.sources.length} source${b.sources.length === 1 ? "" : "s"} (${ok} returned evidence) and reconstructed ${b.executions.length} execution record${b.executions.length === 1 ? "" : "s"} with ${steps} operation${steps === 1 ? "" : "s"}, ${failures} of which failed.${top ? ` Most significant: ${top.title}.` : ""}`;
  return { schema: "solace.agent-case.v1", subject, summary, nodes: [...b.nodes.values()], edges: b.edges, executions: b.executions, findings: b.findings, sources: b.sources, limitations: b.limitations, createdAt: b.now };
}

export async function investigateIdentifier(input: string, ctx: { workspaceId: string | null; deps: Deps; now?: string }): Promise<AgentCase> {
  const id: Identifier = identify(input);
  const b = new CaseBuilder(ctx.now ?? new Date().toISOString());
  const deps = ctx.deps;
  const network = id.network ?? "mainnet";
  let label = id.value;

  if (id.kind === "unrecognised" || id.kind === "unsupported") {
    b.source({ connector: "discovery", label: "Identifier", target: id.input, status: "skipped", detail: id.reason ?? "Not supported.", records: 0 });
  } else if (id.kind === "evm-address") {
    label = `Wallet ${shortAddr(id.value)}`;
    const claims = claimsAbout("wallet", id.value);
    const walletId = await walletIntoCase(b, deps, network, id.value, "the subject");
    for (const { entry, claim } of claims) {
      const agent = b.node({ id: `agent:directory:${entry.id}`, kind: "agent", label: entry.name, attrs: { platform: entry.platform, platformUrl: entry.platformUrl }, provenance: [claimProv(b, claim.source, `${entry.platform}'s own page.`)] });
      b.edge(agent, walletId, "controls", claimProv(b, claim.source, `${entry.platform} states that ${entry.name} uses this wallet (${claim.label}) on ${claim.source}, read ${claim.readOn}. Not independently verified.`));
      b.source({ connector: "directory", label: "Public agent directory", target: id.value, status: "ok", detail: `${entry.platform} lists this wallet for ${entry.name}. Investigate ${entry.ref} for everything it publishes.`, records: 1 });
    }
    if (!claims.length) b.source({ connector: "directory", label: "Public agent directory", target: id.value, status: "empty", detail: "No public agent in the directory claims this wallet.", records: 0 });
  } else if (id.kind === "evm-tx") {
    label = `Transaction ${shortAddr(id.value)}`;
    let ev: OnchainEvidence | null = null;
    try {
      ev = await deps.txEvidence(network, id.value as Hex);
    } catch (e) {
      b.source({ connector: "robinhood-chain", label: "Transaction", target: id.value, status: isDataSourceError(e) && e.code === "NOT_FOUND" ? "empty" : "error", detail: errText(e), records: 0 });
    }
    if (ev) {
      b.source({ connector: "robinhood-chain", label: "Transaction", target: id.value, status: "ok", detail: `Status ${ev.txs[0].status}, block ${ev.txs[0].block.number}, sent by ${ev.txs[0].from}.`, records: 1 });
      txsIntoCase(b, network, ev);
      const run = onchainRun(network, null, ev.txs, null, b.now);
      if (run) addExecution(b, "robinhood-chain", run, prov(b, "robinhood-chain", `${RPC(network)} · ${id.value}`, "verified"));
      for (const { entry, claim } of claimsAbout("wallet", ev.txs[0].from.toLowerCase())) {
        const agent = b.node({ id: `agent:directory:${entry.id}`, kind: "agent", label: entry.name, attrs: { platform: entry.platform }, provenance: [claimProv(b, claim.source, `${entry.platform}'s own page.`)] });
        b.edge(agent, `wallet:${network}:${ev.txs[0].from.toLowerCase()}`, "controls", claimProv(b, claim.source, `${entry.platform} states that ${entry.name} uses this wallet on ${claim.source}, read ${claim.readOn}.`));
      }
    }
  } else if (id.kind === "erc8004-agent") {
    label = `ERC-8004 agent #${id.agentId}`;
    const ident = await identityIntoCase(b, deps, network, id.registry!, id.agentId!);
    for (const { entry, claim } of claimsAbout("erc8004", id.agentId!)) {
      const agent = b.node({ id: `agent:directory:${entry.id}`, kind: "agent", label: entry.name, attrs: { platform: entry.platform }, provenance: [claimProv(b, claim.source, `${entry.platform}'s own page.`)] });
      b.edge(agent, ident.id, "has-identity", claimProv(b, claim.source, `${entry.platform} states this on ${claim.source}, read ${claim.readOn}.`));
      b.limit(`${entry.platform} says this identity is ${entry.name}. Investigate ${entry.ref} to include its other published wallets and feed.`);
    }
    const wallets = [...new Set([ident.owner, ident.agentWallet].filter((x): x is string => !!x))].slice(0, MAX_WALLETS);
    for (const w of wallets) await walletIntoCase(b, deps, network, w, w === ident.owner ? "identity owner" : "declared agent wallet");
  } else if (id.kind === "directory") {
    const entry = directoryById(id.directoryId!)!;
    label = `${entry.name} (${entry.platform})`;
    await directoryIntoCase(b, deps, entry, network);
  } else if (id.kind === "workspace-ref") {
    label = id.value;
    const found = ctx.workspaceId ? await deps.workspaceRuns(ctx.workspaceId, id.value) : [];
    if (!found.length)
      b.source({ connector: "workspace", label: "This workspace", target: id.value, status: "empty", detail: ctx.workspaceId ? "No SDK run or OpenHands investigation in this workspace has this id. To investigate an OpenHands conversation, connect the agent first; to investigate a trace, upload it." : "This browser has no workspace yet, so there are no runs to look up.", records: 0 });
    for (const f of found) {
      b.source({ connector: f.source, label: f.source === "solace-sdk" ? "Solace SDK run" : "OpenHands investigation", target: f.ref, status: "ok", detail: `${f.report.stats.events} events.`, records: f.report.stats.events });
      const key = `${f.source}:${f.ref}`;
      b.executions.push({ key, source: f.source, report: f.report });
      b.node({ id: `execution:${key}`, kind: "execution", label: f.report.conversation.title ?? f.ref, attrs: { framework: f.report.framework, status: f.report.conversation.executionStatus }, provenance: [prov(b, f.source, f.ref, "verified")] });
      for (const x of f.report.findings.filter((x) => x.severity !== "low")) b.finding({ severity: x.severity, basis: x.basis === "recorded" ? "verified" : "inferred", confidence: x.confidence, title: x.title, detail: x.detail, evidence: [`execution:${key}`], recommendation: x.recommendation });
    }
  }
  return finish(b, { input: id.input, kind: id.kind, label, canonical: id.value });
}

/** An uploaded execution record. Parse errors are thrown (ImportError) for the caller to show. */
export function investigateFile(fileName: string, text: string, now = new Date().toISOString()): AgentCase {
  const b = new CaseBuilder(now);
  const { format, runs } = importExecutionFile(fileName, text, now);
  const source = `import-${format}`;
  b.source({ connector: source, label: IMPORT_FORMAT_LABEL[format], target: fileName.slice(0, 120), status: "ok", detail: `${runs.length} execution${runs.length === 1 ? "" : "s"} in the file.`, records: runs.reduce((n, r) => n + r.eventCount, 0) });
  for (const run of runs) addExecution(b, source, run, prov(b, source, fileName.slice(0, 120), "verified", { note: "Read from the uploaded file. Solace cannot confirm the file is complete or unaltered." }));
  b.limit("Built from an uploaded file: Solace verified what the file records, not that the file is complete or unaltered. The file itself is not kept.");
  return finish(b, { input: fileName.slice(0, 120), kind: "file", label: `${IMPORT_FORMAT_LABEL[format]}: ${fileName.slice(0, 80)}`, canonical: fileName.slice(0, 120) });
}

export const defaultDeps = (workspaceRuns: Deps["workspaceRuns"]): Deps => ({ walletEvidence, txEvidence, resolveErc8004, identityHistory, readFeed: (u) => readFeed(u), workspaceRuns });
