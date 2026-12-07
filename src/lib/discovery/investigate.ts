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
import { ONCHAIN_PROFILE, onchainRun, txEvidence, walletEvidence, type OnchainEvidence } from "./sources/onchain";
import { nomadAccountEvidence, nomadAgentEvidence, type NomadAccountEvidence, type NomadAgentEvidence, type NomadOpsEvidence, type NomadScan, type NomadTokenMeta } from "./sources/nomad";
import { describeGaps } from "./sources/logScan";
import { nomadEnabled } from "./nomadFlag";
import { NOMAD, opKind, type NomadAccount, type NomadOp } from "./sources/nomadDecode";
import type { ToolStep } from "@/lib/agents/types";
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
  /** A Nomad agent token, its creator account, its (inferred) agent wallet and that wallet's operations. */
  nomadAgent: (network: NetworkId, tokenId: string) => Promise<NomadAgentEvidence>;
  /** Whether an address is a Nomad account (main account or agent wallet), and its operations. */
  nomadAccount: (network: NetworkId, address: string) => Promise<NomadAccountEvidence>;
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

// ------------------------------------------------------------------ Nomad (on-chain evidence only)

/**
 * What Nomad's public chain records can and cannot show. Added to every case that uses them.
 * A Nomad run checks the market, asks its models and decides; only a resulting trade reaches the chain.
 */
export const NOMAD_LIMITS = [
  "Nomad agents: Solace reads only Robinhood Chain records. Nomad's run records (what each run checked, which tools it called, what its models answered and why it traded or not) are private to the agent's creator and are not read.",
  "A Nomad run that decided not to trade leaves no on-chain record, so on-chain activity is not a list of runs. Operations a bundler refused before submitting them (for example a failed simulation) are not on-chain either.",
  "Token names for anything other than USDG, NOMAD and WETH are the tokens' own symbol() answers, which any token can choose.",
];

const NOMAD_SRC = "nomad-onchain";
const RPC_NOMAD = (what: string) => `${RPC("mainnet")} · ${what}`;

function fmtUnits(raw: string, decimals: number): string {
  const v = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "").slice(0, 6);
  return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
const tokenName = (tokens: Record<string, NomadTokenMeta>, a: string) => tokens[a]?.symbol ?? shortAddr(a);
const amount = (tokens: Record<string, NomadTokenMeta>, token: string, raw: string) => (tokens[token] ? `${fmtUnits(raw, tokens[token].decimals)} ${tokens[token].symbol}` : `${raw} base units of ${shortAddr(token)}`);
/**
 * Who signed an operation, from its nonce key (derived). Entity 0 is the account's owner key. Any other
 * entity is a session key: on agent wallets Nomad's wallet code installs one for its hosted runner, so the
 * runner is named only as an inference from that code; the chain records the key, not who holds it.
 */
function signerLabel(op: NomadOp, account: NomadAccount): string {
  if (op.signer === "owner") return "the account's owner key";
  const installed = op.signer === "session-key-install" ? ", installed by this operation" : "";
  return account.role === "agent" ? `a session key (Nomad's runner, inferred from Nomad's wallet code${installed})` : `a non-owner validation, entity ${op.entityId}${installed}`;
}

function opStep(op: NomadOp, seq: number, tokens: Record<string, NomadTokenMeta>, times: Record<string, number>, account: NomadAccount): ToolStep {
  const at = times[op.block] ? new Date(times[op.block] * 1000).toISOString() : null;
  const kind = opKind(op);
  const swap = op.calls.find((c) => c.swap)?.swap;
  const parts = op.calls.map((c) => {
    // A failed operation's transfers were undone: show what it asked for, not a received amount of 0.
    if (c.swap && !op.success) return `attempt to swap ${amount(tokens, c.swap.tokenIn, c.swap.amountIn)} on Stoa for at least ${amount(tokens, c.swap.tokenOut, c.swap.minOut)}${c.swap.recipientIsAccount ? "" : `, payable to ${c.swap.recipient}`} (undone)`;
    if (c.swap && c.swap.received === null) return `swap ${amount(tokens, c.swap.tokenIn, c.swap.amountIn)} on Stoa for at least ${amount(tokens, c.swap.tokenOut, c.swap.minOut)}${c.swap.recipientIsAccount ? "" : `, payable to ${c.swap.recipient}`} (amount received not attributable to this swap)`;
    if (c.swap) return `swap ${amount(tokens, c.swap.tokenIn, c.swap.amountIn)} for ${amount(tokens, c.swap.tokenOut, c.swap.received!)} on Stoa (minimum ${amount(tokens, c.swap.tokenOut, c.swap.minOut)})${c.swap.recipientIsAccount ? "" : `, paid out to ${c.swap.recipient}`}`;
    if (c.kind === "approve") return c.amount === "0" ? `set ${tokenName(tokens, c.target)}'s allowance for ${c.spender === NOMAD.stoaRouter ? "Stoa's router" : c.spender} to zero (moves no tokens)` : `approve ${c.spender === NOMAD.stoaRouter ? "Stoa's router" : c.spender} for ${amount(tokens, c.target, c.amount!)}`;
    const eth = c.valueWei !== "0" && c.kind !== "eth-transfer" ? ` with ${fmtUnits(c.valueWei, 18)} ETH` : "";
    if (c.kind === "transfer") return `send ${amount(tokens, c.target, c.amount!)} to ${c.to}${eth}`;
    if (c.kind === "eth-transfer") return `send ${fmtUnits(c.amount!, 18)} ETH to ${c.to}`;
    if (c.kind === "nomad-mint") return `mint Nomad agent "${c.mint?.name}"${eth}`;
    if (c.kind === "empty-call") return `call ${c.target} with no data`;
    return `call ${c.selector} on ${c.target}${eth}`;
  });
  if (!parts.length) parts.push("deploy the account (no call)");
  const failure = !op.success ? `The EntryPoint reports this operation failed${op.revertReason ? ` (revert data ${op.revertReason})` : ""}; its calls were undone and the gas was still paid.` : null;
  // A receipt that cannot be checked swap by swap is noted on the step, but the operation itself succeeded:
  // its status follows the EntryPoint's verdict only.
  const swaps = op.calls.flatMap((c) => (c.swap ? [c.swap] : []));
  const checkNote = !op.success ? "" : swaps.some((x) => x.evidence === "unattributable") ? ` Its ${swaps.length} swaps could not be told apart in the receipt (router events missing or out of step with the calls), so no received amount is attributed to any one of them.` : swaps.some((x) => !x.consistent) ? " A swap in it could not be reconciled with its receipt (amount paid, minimum received or the router's own event)." : "";
  return {
    type: "tool",
    id: op.userOpHash,
    seq,
    tool: kind,
    label: `${kind}${swaps.length > 1 ? ` (${swaps.length} swaps)` : swap ? ` ${tokenName(tokens, swap.tokenIn)} → ${tokenName(tokens, swap.tokenOut)}` : ""}`,
    target: op.calls.map((c) => c.target).join(", "),
    input: `${parts.join("; ")}. Signed by ${signerLabel(op, account)}${op.deploysAccount ? "; this operation also deployed the account" : ""}.`,
    output: op.success ? `Succeeded in transaction ${op.txHash} (block ${op.block}); gas ${fmtUnits(op.actualGasCostWei, 18)} ETH paid by Nomad's paymaster.${op.calls.some((c) => c.valueWei !== "0") ? " ETH sent with a call is read from the calldata (native ETH leaves no log); the operation's success shows it was sent." : ""}${op.moves.length ? ` Token movements of ${shortAddr(account.address)}: ${op.moves.map((m) => `${m.from === account.address ? "−" : "+"}${amount(tokens, m.token, m.amount)}`).join(", ")}.` : ""}${checkNote}` : null,
    startedAt: at,
    finishedAt: at,
    durationMs: null,
    status: op.success ? "succeeded" : "failed",
    failure,
    retryOf: null,
    riskFlag: null,
    actionEventId: op.txHash,
    resultEventId: op.txHash,
    actor: signerLabel(op, account),
  };
}

/** A Nomad account's sponsored operations as one on-chain record, with its transactions and findings. */
function nomadOpsIntoCase(b: CaseBuilder, account: NomadAccount, walletNode: string, ev: NomadOpsEvidence, tokens: Record<string, NomadTokenMeta>, times: Record<string, number>, agentNode?: string) {
  const ref = RPC_NOMAD(`UserOperationEvent(sender ${account.address}, paymaster ${NOMAD.paymaster}) on EntryPoint ${NOMAD.entryPoint}`);
  // With part of the history unread, the count is a lower bound and "none" cannot be claimed.
  const gaps = ev.gaps ?? [];
  const partial = gaps.length ? ` Part of the history could not be read (${describeGaps(gaps)}), so there may be more.` : "";
  b.source({ connector: NOMAD_SRC, label: "Operations paid by Nomad's paymaster", target: account.address, status: ev.total ? "ok" : gaps.length ? "error" : "empty", detail: ev.total ? `${gaps.length ? "At least " : ""}${ev.total} operation${ev.total === 1 ? "" : "s"} since block ${NOMAD.firstBlock.toLocaleString("en-US")}; the newest ${ev.ops.length} decoded and checked against their receipts.${partial}` : gaps.length ? `No operation was found in the part of the history that could be read.${partial}` : "Nomad's paymaster has paid for no operation of this account.", records: ev.total });
  for (const f of ev.failed) b.limit(`Operation in ${f.hash} could not be decoded: ${f.reason}`);
  if (ev.total > ev.ops.length + ev.failed.length) b.limit(`${ev.total - ev.ops.length - ev.failed.length} older operations of ${shortAddr(account.address)} were counted but not decoded (the newest ${ev.ops.length} are shown).`);
  if (!ev.ops.length) return;
  const p = prov(b, NOMAD_SRC, ref, "verified", { note: "Decoded from each transaction's calldata and checked against its receipt. The signer is derived from the operation's nonce key." });
  const steps = ev.ops.map((op, i) => opStep(op, i, tokens, times, account));
  const ts = ev.ops.map((o) => times[o.block]).filter(Boolean);
  const role = account.role === "agent" ? "agent wallet" : "main account";
  const run: NormalizedRun = {
    framework: "onchain",
    conversation: { id: `nomad-${account.address}`, title: `On-chain activity of Nomad ${role} ${shortAddr(account.address)}`, executionStatus: null, model: null, repository: null, createdAt: ts.length ? new Date(Math.min(...ts) * 1000).toISOString() : null, updatedAt: ts.length ? new Date(Math.max(...ts) * 1000).toISOString() : null, agent: account.address },
    steps,
    notes: [],
    eventCount: ev.ops.length,
    unknownEventKinds: [],
    limitations: [
      `Each step is one ERC-4337 operation the ${role} sent and Nomad's paymaster paid for, decoded from its transaction and checked against its receipt. Steps are operations, not runs: a run that made no trade has no step here.`,
      "In this record \"tool calls\" are on-chain operations and \"duration\" is the time from the first to the last operation shown, not how long any run took. Each run's own steps, tool calls and timing are in Nomad's private run records and are not read.",
      "Which key signed each operation (the owner key, or a session key) is derived from the operation's nonce key. That a session key on an agent wallet is Nomad's runner is inferred from Nomad's wallet code, which installs one for its runner; the chain does not record who holds a key.",
    ],
    profile: ONCHAIN_PROFILE,
    fetchedAt: b.now,
  };
  addExecution(b, NOMAD_SRC, run, p, agentNode);
  for (const op of ev.ops) {
    const tp = prov(b, NOMAD_SRC, RPC_NOMAD(`eth_getTransactionReceipt ${op.txHash}`), "verified", { note: "Submitted by a bundler through the EntryPoint; the operation inside it is the account's." });
    const tx = b.node({ id: `transaction:mainnet:${op.txHash}`, kind: "transaction", label: `${opKind(op)} ${shortAddr(op.txHash)}`, attrs: { hash: op.txHash, status: op.success ? "success" : "operation failed", block: op.block, time: times[op.block] ? new Date(times[op.block] * 1000).toISOString() : null, from: account.address, to: NOMAD.entryPoint, method: "handleOps (ERC-4337 operation)", interpretation: steps.find((s) => s.id === op.userOpHash)?.input ?? null }, provenance: [tp] });
    b.edge(walletNode, tx, "sent", tp);
  }
  // Findings, each grounded in decoded operations.
  const bySigner = { owner: 0, "session-key": 0, "session-key-install": 0 };
  for (const op of ev.ops) bySigner[op.signer]++;
  const runner = bySigner["session-key"] + bySigner["session-key-install"];
  if (account.role === "agent")
    b.finding({ severity: "low", basis: "derived", confidence: "high", title: ev.ops.length === 1 ? `The one decoded operation of ${shortAddr(account.address)} was signed with ${runner ? "a session key" : "the owner key"}` : `${runner} of the ${ev.ops.length} decoded operations of ${shortAddr(account.address)} were signed with a session key, ${bySigner.owner} with the owner key`, detail: `The key is read from each operation's nonce key. Nomad's wallet code installs a session key for its hosted runner, limited to approvals and Stoa swaps, so the session-key operations are inferred to be the runner's; the chain does not record who holds the key. Owner-key operations are the creator's own, such as withdrawals.${bySigner["session-key-install"] ? ` The session key was installed by ${bySigner["session-key-install"] === 1 ? "one operation" : `${bySigner["session-key-install"]} operations`} in this range.` : ""}`, evidence: [walletNode, ...ev.ops.slice(-3).map((o) => `transaction:mainnet:${o.txHash}`)], recommendation: null });
  for (const op of ev.ops) {
    const swaps = op.calls.flatMap((c) => (c.swap ? [c.swap] : []));
    if (!op.success) {
      b.finding({ severity: "medium", basis: "verified", confidence: "high", title: `Operation in ${shortAddr(op.txHash)} failed`, detail: `The EntryPoint's UserOperationEvent reports success = false for this ${opKind(op)} signed by ${signerLabel(op, account)}. Its calls were undone; Nomad's paymaster still paid ${fmtUnits(op.actualGasCostWei, 18)} ETH of gas. The chain does not record why the run attempted it.`, evidence: [`transaction:mainnet:${op.txHash}`], recommendation: "Check the token's allowance, the swap's minimum output and its deadline at that block." });
      // Its transfers were undone, so there is no swap outcome to check and nothing was paid out.
      continue;
    }
    const nth = (i: number) => (swaps.length > 1 ? ` (swap ${i + 1} of ${swaps.length})` : "");
    if (swaps.some((x) => x.evidence === "unattributable"))
      b.finding({ severity: "medium", basis: "derived", confidence: "high", title: `The ${swaps.length} swaps in ${shortAddr(op.txHash)} could not be checked one by one`, detail: `The operation made ${swaps.length} Stoa swaps, but the router swap events in its receipt do not pair one to one with those calls (some are missing or extra), so Solace cannot tell which transfers belong to which swap. No received amount is attributed to any of them, and none is added up across them. This is not by itself evidence of loss.`, evidence: [`transaction:mainnet:${op.txHash}`], recommendation: "Inspect the transaction's logs on the explorer." });
    swaps.forEach((sw, i) => {
      if (sw.evidence !== "unattributable" && !sw.consistent)
        b.finding({ severity: "medium", basis: "derived", confidence: "medium", title: `Swap in ${shortAddr(op.txHash)}${nth(i)} could not be reconciled with its receipt`, detail: `Call: ${sw.amountIn} in, at least ${sw.minOut} out. Receipt${sw.evidence === "own-logs" && swaps.length > 1 ? " (this swap's own logs)" : ""}: ${sw.paid} paid to the router, ${sw.received} received from it; router event ${sw.routerEventMatches === null ? "absent" : sw.routerEventMatches ? "matches" : "differs"}. Tokens that take a fee on transfer, or a route that pays out from a pool rather than the router, also produce this, so it is not by itself evidence of loss.`, evidence: [`transaction:mainnet:${op.txHash}`], recommendation: "Inspect the transaction's logs on the explorer." });
      if (!sw.recipientIsAccount)
        b.finding({ severity: account.role === "agent" && op.signer !== "owner" ? "high" : "low", basis: "verified", confidence: "high", title: `Swap in ${shortAddr(op.txHash)}${nth(i)} paid out to ${sw.recipient === NOMAD.treasury ? "Nomad's treasury" : shortAddr(sw.recipient)}, not to the account`, detail: `Signed by ${signerLabel(op, account)}: swapped ${amount(tokens, sw.tokenIn, sw.amountIn)} and the output${sw.received !== null ? ` (${amount(tokens, sw.tokenOut, sw.received)})` : ""} went to ${sw.recipient}.${sw.recipient === NOMAD.treasury ? " Paying Nomad's treasury from a main account matches Nomad's credit top-ups paid in $NOMAD (inferred from Nomad's code, not stated on-chain)." : ""}`, evidence: [`transaction:mainnet:${op.txHash}`], recommendation: account.role === "agent" && op.signer !== "owner" ? "A runner swap that pays out elsewhere moves the agent's funds out of its wallet; ask Nomad why." : null });
    });
  }
}

function accountNode(b: CaseBuilder, a: NomadAccount): string {
  const p = prov(b, NOMAD_SRC, RPC_NOMAD(`SemiModularAccountDeployed(${a.address}) from factory ${NOMAD.accountFactory}`), "verified", { note: `${a.role === "main" ? "Salt 0: a creator's main Nomad account (Nomad's convention)." : "Salt other than 0: a Nomad agent wallet (Nomad's convention)."} The owner is the one the factory recorded at deployment; a later change of owner is not checked.` });
  const id = b.node({ id: `wallet:mainnet:${a.address}`, kind: "wallet", label: `${shortAddr(a.address)} · Nomad ${a.role === "main" ? "main account" : "agent wallet"}`, attrs: { address: a.address, network: "mainnet", nomadRole: a.role === "main" ? "main account" : "agent wallet", owner: a.owner, salt: a.salt, setUpAt: a.createdAt, deployedInBlock: a.deployBlock }, provenance: [p] });
  const owner = b.node({ id: `wallet:mainnet:${a.owner}`, kind: "wallet", label: `${shortAddr(a.owner)} · owner (creator's sign-in wallet)`, attrs: { address: a.owner, network: "mainnet" }, provenance: [p] });
  b.edge(id, owner, "owned-by", p);
  return id;
}

/** `nomad:agent:<id>`: the token, its creator, its wallet (inferred) and the wallet's operations. Returns a label. */
async function nomadAgentIntoCase(b: CaseBuilder, deps: Deps, network: NetworkId, tokenId: string): Promise<string | null> {
  for (const l of NOMAD_LIMITS) b.limit(l);
  let ev: NomadAgentEvidence;
  try {
    ev = await deps.nomadAgent(network, tokenId);
  } catch (e) {
    b.source({ connector: NOMAD_SRC, label: "Nomad agent token (NomadAgents)", target: `#${tokenId}`, status: "error", detail: errText(e), records: 0 });
    return null;
  }
  if (!ev.ok) {
    b.source({ connector: NOMAD_SRC, label: "Nomad agent token (NomadAgents)", target: `#${tokenId}`, status: ev.reason === "not-minted" ? "empty" : "skipped", detail: ev.detail, records: 0 });
    return null;
  }
  const ref = RPC_NOMAD(`agent(${tokenId}), ownerOf(${tokenId}) and Minted(${tokenId}) on NomadAgents ${NOMAD.agents}`);
  const p = prov(b, NOMAD_SRC, ref, "verified");
  const name = ev.mint?.name ?? `#${tokenId}`;
  const agent = b.node({ id: `agent:nomad:${tokenId}`, kind: "agent", label: `${name} (Nomad agent #${tokenId})`, attrs: { platform: "Nomad", platformUrl: "https://www.thenomad.website", tokenId, name: ev.mint?.name ?? null, packageHash: ev.mint?.packageHash ?? null, packageLink: ev.uri || null, mintedAt: ev.mintedAt, holder: ev.holder }, provenance: [p] });
  const ident = b.node({ id: `identity:eip155:${NOMAD.chainId}:${NOMAD.agents}:${tokenId}`, kind: "identity", label: `Nomad agent token #${tokenId}`, attrs: { registry: NOMAD.agents, tokenId, standard: "ERC-721 (NomadAgents)", packageHash: ev.mint?.packageHash ?? null }, provenance: [p] });
  b.edge(agent, ident, "has-identity", p);
  b.edge(ident, b.node({ id: `wallet:mainnet:${ev.holder}`, kind: "wallet", label: shortAddr(ev.holder), attrs: { address: ev.holder, network: "mainnet" }, provenance: [p] }), "owned-by", p);
  b.source({ connector: NOMAD_SRC, label: "Nomad agent token (NomadAgents)", target: `#${tokenId}`, status: "ok", detail: `"${name}", minted ${ev.mintedAt ?? "at an unknown time"}${ev.mint ? ` in block ${ev.mint.block.toLocaleString("en-US")}` : ""}; held by ${ev.holder}.`, records: 1 });
  if (ev.mint) {
    const mp = prov(b, NOMAD_SRC, RPC_NOMAD(`Minted(${tokenId}) log in ${ev.mint.txHash}`), "verified", { note: "The token was minted in this transaction." });
    const t = ev.blockTimes[ev.mint.block];
    const tx = b.node({ id: `transaction:mainnet:${ev.mint.txHash}`, kind: "transaction", label: `mint ${shortAddr(ev.mint.txHash)}`, attrs: { hash: ev.mint.txHash, block: ev.mint.block, time: t ? new Date(t * 1000).toISOString() : null, from: ev.mint.creator, to: NOMAD.agents, method: "mint", interpretation: `Minted Nomad agent #${tokenId} "${name}" with package hash ${ev.mint.packageHash}` }, provenance: [mp] });
    b.edge(ident, tx, "recorded-in", mp);
  }
  const scanNote = scanText(ev.scan);
  nomadGapLimits(b, ev.scan);
  if (ev.creatorAccount) {
    const creator = accountNode(b, ev.creatorAccount);
    if (ev.mint) b.edge(creator, `transaction:mainnet:${ev.mint.txHash}`, "sent", prov(b, NOMAD_SRC, RPC_NOMAD(`Minted(${tokenId}) creator`), "verified", { note: "The creator account minted the token through an ERC-4337 operation." }));
    b.source({ connector: NOMAD_SRC, label: "Nomad account factory", target: ev.creatorAccount.address, status: "ok", detail: `The token was minted by a Nomad ${ev.creatorAccount.role === "main" ? "main account" : "agent wallet"} whose owner at deployment was ${ev.creatorAccount.owner}. That owner has ${ev.walletNote?.startsWith("Part of the owner's") ? "at least " : ""}${ev.ownerAgentWallets} deployed agent wallet${ev.ownerAgentWallets === 1 ? "" : "s"}. ${scanNote}`, records: 1 + ev.ownerAgentWallets });
  } else b.source({ connector: NOMAD_SRC, label: "Nomad account factory", target: ev.mint?.creator ?? `#${tokenId}`, status: ev.creatorChecked === false ? "error" : "empty", detail: `${ev.walletNote ?? ""} ${scanNote}`.trim(), records: 0 });
  if (!ev.wallet) {
    if (ev.walletNote) b.limit(`Nomad agent #${tokenId}: ${ev.walletNote}`);
    return `${name} (Nomad agent #${tokenId})`;
  }
  const w = ev.wallet;
  const walletNode = accountNode(b, w.account);
  b.edge(agent, walletNode, "controls", prov(b, NOMAD_SRC, RPC_NOMAD("account factory salt and Minted block time"), "inferred", { confidence: w.confidence, note: `Inferred, not recorded on-chain: this agent wallet was set up at ${w.account.createdAt} (the time in its salt) and the same owner's main account minted token #${tokenId} ${w.deltaSec} seconds later${w.confidence === "high" ? ", with no other mint by that account within the window" : ", with another mint close by"}; no other wallet of the owner was set up just before this mint. Nomad registers the pair off-chain.` }));
  if (ev.ops) nomadOpsIntoCase(b, w.account, walletNode, ev.ops, ev.tokens, ev.blockTimes, agent);
  else if (ev.opsError) nomadOpsUnavailable(b, w.account.address, ev.opsError);
  return `${name} (Nomad agent #${tokenId})`;
}

/** A contract wallet that turns out to be a Nomad account: its role, owner, linked token (inferred) and operations. */
async function nomadAccountIntoCase(b: CaseBuilder, deps: Deps, network: NetworkId, address: string, walletNode: string) {
  let ev: NomadAccountEvidence;
  try {
    ev = await deps.nomadAccount(network, address);
  } catch (e) {
    b.source({ connector: NOMAD_SRC, label: "Nomad account check", target: address, status: "error", detail: errText(e), records: 0 });
    return;
  }
  if (!ev.account) {
    b.source({ connector: NOMAD_SRC, label: "Nomad account check", target: address, status: "empty", detail: "Not deployed by the account factory Nomad uses, so not a Nomad account.", records: 0 });
    return;
  }
  for (const l of NOMAD_LIMITS) b.limit(l);
  nomadGapLimits(b, ev.scan);
  const a = ev.account;
  accountNode(b, a);
  // A smart account sends nothing itself: bundlers submit its operations, so "no sent transactions" is expected.
  const sent = b.findings.find((f) => f.title === `Sent transactions of ${shortAddr(address)} are not visible in the scanned range`);
  if (sent)
    Object.assign(sent, { severity: "low", basis: "derived", title: `${shortAddr(address)} sends no transactions itself: it is an ERC-4337 smart account`, detail: "Its actions are operations that bundlers submit through the EntryPoint, so they appear as the bundler's transactions. They are listed below from the EntryPoint's events instead.", recommendation: null } satisfies Partial<typeof sent>);
  b.source({ connector: NOMAD_SRC, label: "Nomad account check", target: address, status: "ok", detail: `A Nomad ${a.role === "main" ? "main account" : "agent wallet"}; its owner at deployment was ${a.owner}.${a.role === "main" ? ` It minted ${ev.mintsComplete === false ? "at least " : ""}${ev.mintedByAccount.length} agent token${ev.mintedByAccount.length === 1 ? "" : "s"}${ev.mintedByAccount.length ? ` (${ev.mintedByAccount.map((m) => `#${m.tokenId}`).join(", ")})` : ""}.` : ""}`, records: 1 });
  let agentNode: string | undefined;
  if (ev.linkedMint) {
    const m = ev.linkedMint.mint;
    agentNode = b.node({ id: `agent:nomad:${m.tokenId}`, kind: "agent", label: `${m.name} (Nomad agent #${m.tokenId})`, attrs: { platform: "Nomad", tokenId: m.tokenId, name: m.name, packageHash: m.packageHash }, provenance: [prov(b, NOMAD_SRC, RPC_NOMAD(`Minted(${m.tokenId}) on NomadAgents`), "verified")] });
    b.edge(agentNode, walletNode, "controls", prov(b, NOMAD_SRC, RPC_NOMAD("account factory salt and Minted block time"), "inferred", { confidence: ev.linkedMint.confidence, note: `Inferred: the wallet was set up at ${a.createdAt} and the owner's main account minted token #${m.tokenId} ${ev.linkedMint.deltaSec} seconds later. Investigate nomad:agent:${m.tokenId} for the token itself.` }));
  } else if (ev.linkNote) b.limit(`Nomad agent wallet ${shortAddr(a.address)}: ${ev.linkNote}`);
  if (ev.ops) nomadOpsIntoCase(b, a, walletNode, ev.ops, ev.tokens, ev.blockTimes, agentNode);
  else if (ev.opsError) nomadOpsUnavailable(b, a.address, ev.opsError);
}

/** "Log scans cover blocks a–b … in n queries", with the retries and unread ranges when there were any. */
function scanText(scan: NomadScan): string {
  const retried = scan.splits ? ` ${scan.splits} range${scan.splits === 1 ? " was" : "s were"} retried in smaller parts after a timeout or a too-large refusal.` : "";
  const unread = scan.gaps?.length ? ` Some ranges could not be read; they are listed in the limitations.` : "";
  return `Log scans cover blocks ${scan.fromBlock.toLocaleString("en-US")}–${scan.toBlock.toLocaleString("en-US")} (Nomad's contracts did not exist earlier) in ${scan.logQueries} queries.${retried}${unread}`;
}

/** One limitation per unread range: the evidence there is missing, which is not the same as absent. */
function nomadGapLimits(b: CaseBuilder, scan: NomadScan) {
  for (const g of scan.gaps ?? [])
    b.limit(`Nomad: ${g.what} could not be read in ${describeGaps([g])} (${g.reason}). Anything recorded there is missing from this case; that is a gap in the evidence, not evidence that nothing happened.`);
}

/** The operations could not be read: say so, and never present the account as inactive. */
function nomadOpsUnavailable(b: CaseBuilder, address: string, reason: string) {
  b.source({ connector: NOMAD_SRC, label: "Operations paid by Nomad's paymaster", target: address, status: "error", detail: `${reason} The token and account evidence above was read; this account's operations were not.`, records: 0 });
  b.limit(`The operations of ${shortAddr(address)} could not be read (${reason.replace(/\.$/, "")}), so this case shows none. That is a gap in the evidence, not a sign that the account was inactive; run the investigation again later.`);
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
    // Nomad accounts are smart accounts: only a contract can be one, so EOAs cost no extra lookups.
    // Only with the experimental connector enabled: off, no Nomad lookup is made.
    if (nomadEnabled() && network === "mainnet" && b.nodes.get(walletId)?.attrs.kind === "contract") await nomadAccountIntoCase(b, deps, network, id.value, walletId);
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
  } else if (id.kind === "nomad-agent" && nomadEnabled()) {
    label = `Nomad agent #${id.agentId}`;
    label = (await nomadAgentIntoCase(b, deps, network, id.agentId!)) ?? label;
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

export const defaultDeps = (workspaceRuns: Deps["workspaceRuns"]): Deps => ({ walletEvidence, txEvidence, resolveErc8004, identityHistory, readFeed: (u) => readFeed(u), nomadAgent: nomadAgentEvidence, nomadAccount: nomadAccountEvidence, workspaceRuns });
