import { explorerLink, NETWORKS } from "@/config/chains";
import { formatAmount, formatUtc } from "@/lib/format/units";
import type { TokenMeta, TxReconstruction } from "@/lib/reconstruct/types";
import type { WalletReport } from "@/lib/reconstruct/wallet";
import type { FinalityStatus } from "@/lib/finality/classify";
import { STAGE_TEXT } from "@/lib/finality/classify";
import type { Relationship } from "@/lib/related/rules";

/** Finality as included in exports. Mirrors the finality API response. */
export type ExportFinality = FinalityStatus & { checkedAt: string; rpcHost?: string };

/** Related-transaction data as included in exports. Mirrors the related API response. */
export interface ExportRelated {
  at: { block: number; position: number };
  relationships: (Relationship & { timestamp: number | null })[];
  coverage: Record<string, unknown>;
  limitations: string[];
}

/** A section that could not be produced at export time is recorded, never silently dropped. */
export type Section<T> = { status: "included"; data: T } | { status: "unavailable"; reason: string };

export interface TxExportExtras {
  finality?: Section<ExportFinality>;
  related?: Section<ExportRelated>;
}

const LABEL: Record<Relationship["type"], string> = {
  "approval-enabled": "Approval that enabled a spend here",
  "approval-used": "Later use of an approval granted here",
  "pool-state-before": "Pool state dependency (earlier change)",
  "pool-state-after": "Pool state dependency (later change)",
  "possible-sandwich": "Possible sandwich",
  "lp-position": "Same liquidity position",
  "asset-inflow": "Previous inflow of an asset spent here",
  "asset-outflow": "Next outflow of an asset received here",
};
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
import { brand } from "@/config/brand";

const amt = (raw: string, token: string | null, tokens: Record<string, TokenMeta>, native = "ETH") =>
  token === null
    ? `${formatAmount(raw, 18)} ${native}`
    : `${formatAmount(raw, tokens[token]?.decimals ?? null)} ${tokens[token]?.symbol ?? token}`;

/** Markdown investigation report. Every inferred line keeps its confidence and evidence. */
export function txReportMarkdown(r: TxReconstruction, note?: string, extras: TxExportExtras = {}): string {
  const n = NETWORKS[r.network];
  const L: string[] = [];
  L.push(`# Transaction investigation`, "");
  L.push(`- **Hash:** \`${r.hash}\``);
  L.push(`- **Network:** ${n.name} (chain ID ${r.chainId})`);
  L.push(`- **Status:** ${r.status}`);
  L.push(`- **Block:** ${r.block.number} at ${formatUtc(r.block.timestamp)}, position ${r.position}`);
  L.push(`- **From:** \`${r.from}\``);
  L.push(`- **To:** ${r.to ? `\`${r.to}\`` : "contract creation"}`);
  L.push(`- **Value:** ${formatAmount(r.value, 18)} ${n.nativeSymbol}`);
  L.push(`- **Fee:** ${formatAmount(r.fee.feeWei, 18)} ${n.nativeSymbol} (${r.fee.gasUsed} gas)`);
  L.push(`- **Explorer:** ${explorerLink(r.network, "tx", r.hash)}`, "");
  if (note?.trim()) L.push(`## Analyst note`, "", note.trim(), "");
  L.push(`## Interpretation`, "");
  for (const i of r.interpretations) {
    L.push(`- **${i.summary}** (inferred, ${i.confidence} confidence)`);
    L.push(`  - Rationale: ${i.rationale}`);
    if (i.evidence.length) L.push(`  - Evidence: ${i.evidence.map((e) => `${e.ref} (${e.note})`).join("; ")}`);
  }
  L.push("", `## Execution sequence`, "");
  for (const s of r.steps) L.push(`${s.seq + 1}. **${s.title}** [${s.provenance}${s.confidence ? `, ${s.confidence}` : ""}]${s.logIndex !== null ? ` (log ${s.logIndex})` : ""}: ${s.detail}`);
  if (r.transfers.length) {
    L.push("", `## Asset transfers (verified)`, "", "| Log | Asset | From | To | Amount |", "|---|---|---|---|---|");
    for (const t of r.transfers)
      L.push(`| ${t.logIndex ?? "tx"} | ${t.kind} | \`${t.from}\` | \`${t.to}\` | ${t.kind === "erc721" ? `#${t.tokenId}` : amt(t.amount, t.token, r.tokens, n.nativeSymbol)} |`);
  }
  if (r.netChanges.length) {
    L.push("", `## Net balance changes (derived)`, "", "| Address | Asset | Change |", "|---|---|---|");
    for (const c of r.netChanges) L.push(`| \`${c.address}\` | ${c.token ?? n.nativeSymbol} | ${amt(c.delta, c.token, r.tokens, n.nativeSymbol)} |`);
  }
  if (extras.finality) {
    L.push("", `## Finality`, "");
    if (extras.finality.status === "unavailable") {
      L.push(`Unavailable at export time: ${extras.finality.reason}`);
    } else {
      const f = extras.finality.data;
      L.push(`- **Stage:** ${f.stage === "unknown" ? "Unknown" : STAGE_TEXT[f.stage].title}${f.stage === "posted" && f.l1Safe ? " (L1 safe)" : ""}`);
      L.push(`- **Guarantee:** ${f.guarantee}`);
      L.push(`- **L1 batch:** ${f.evidence.batch.batch ? `#${f.evidence.batch.batch}` : f.evidence.batch.status === "no-batch" ? "not posted yet" : "unavailable"}${f.evidence.batch.l1Confirmations !== null ? `, ${f.evidence.batch.l1Confirmations} L1 confirmations` : ""}`);
      L.push(`- **Finalized through block:** ${f.evidence.tags.finalized ?? "unavailable"}; **L1 safe through block:** ${f.evidence.tags.safe ?? "unavailable"}`);
      L.push(`- **Checked:** ${f.checkedAt}. Stages follow https://docs.robinhood.com/chain/transaction-finality/ and are determined from the RPC's safe/finalized tags and the NodeInterface batch lookup, not block counts.`);
      for (const n of f.notes) L.push(`- Note: ${n}`);
    }
  }
  if (extras.related) {
    L.push("", `## Related transactions`, "");
    if (extras.related.status === "unavailable") {
      L.push(`Unavailable at export time: ${extras.related.reason}`);
    } else {
      const rel = extras.related.data;
      if (!rel.relationships.length) {
        L.push("No evidence-backed relationships were found within the searched ranges.");
      } else {
        L.push("| Direction | Relationship | Provenance | Confidence | Transaction | Block |", "|---|---|---|---|---|---|");
        for (const x of rel.relationships)
          L.push(`| ${x.direction} | ${LABEL[x.type]} | ${x.provenance} | ${x.confidence} | \`${x.tx}\` | ${x.at.block} |`);
        L.push("");
        for (const x of rel.relationships) {
          L.push(`- **${LABEL[x.type]}** (${x.provenance}, ${x.confidence}): ${esc(x.summary)}`);
          L.push(`  - Rationale: ${esc(x.rationale)}`);
          L.push(`  - Evidence: ${x.evidence.map((e) => `${e.side === "this" ? "this tx" : "related tx"} ${e.ref} (${esc(e.note)})`).join("; ")}`);
        }
      }
      L.push("", "Relationships are established only from event-log structure, never from timing or shared addresses alone.");
      for (const l of rel.limitations) L.push(`- ${l}`);
    }
  }
  L.push("", `## Limitations`, "");
  for (const l of r.limitations) L.push(`- ${l}`);
  L.push("", `---`, `Generated by ${brand.name} from ${r.source.rpcHost} at ${r.source.fetchedAt}. Schema ${r.schema}.`);
  return L.join("\n");
}

/**
 * Machine-readable investigation export. The reconstruction is embedded unchanged
 * (schema solace.tx.v1); finality and related data sit alongside with explicit status.
 */
export function txExportJson(r: TxReconstruction, extras: TxExportExtras, note?: string, exportedAt = new Date().toISOString()) {
  return {
    schema: "solace.tx-export.v1" as const,
    exportedAt,
    network: r.network,
    hash: r.hash,
    note: note?.trim() || null,
    reconstruction: r,
    finality: extras.finality ?? { status: "unavailable" as const, reason: "Not requested." },
    related: extras.related ?? { status: "unavailable" as const, reason: "Not requested." },
  };
}

export function walletReportMarkdown(w: WalletReport, note?: string): string {
  const n = NETWORKS[w.network as keyof typeof NETWORKS];
  const L: string[] = [];
  L.push(`# Wallet investigation`, "");
  L.push(`- **Address:** \`${w.address}\``);
  L.push(`- **Network:** ${n.name} (chain ID ${w.chainId})`);
  L.push(`- **Account type:** ${w.kind}`);
  L.push(`- **Balance (latest):** ${w.balanceWei !== null ? `${formatAmount(w.balanceWei, 18)} ${n.nativeSymbol}` : "unavailable"}`);
  L.push(`- **Nonce:** ${w.nonce ?? "unavailable"}`);
  L.push(`- **Scanned blocks:** ${w.scan.fromBlock} to ${w.scan.toBlock}${w.scan.fromTimestamp && w.scan.toTimestamp ? ` (${formatUtc(w.scan.fromTimestamp)} to ${formatUtc(w.scan.toTimestamp)})` : ""}`, "");
  if (note?.trim()) L.push(`## Analyst note`, "", note.trim(), "");
  L.push(`## Token flows in scanned range (derived)`, "", "| Token | In | Out | Net | Transfers |", "|---|---|---|---|---|");
  for (const f of w.tokenFlows) {
    // Same rule as the page: an ERC-721 flow is a count of NFTs, never scaled by self-reported decimals.
    const d = f.standard === "erc721" ? 0 : (w.tokens[f.token]?.decimals ?? null);
    L.push(`| ${w.tokens[f.token]?.symbol ?? f.token} | ${formatAmount(f.inTotal, d)} | ${formatAmount(f.outTotal, d)} | ${formatAmount(f.net, d)} | ${f.transfers} |`);
  }
  const cpTotal = w.totals.counterparties ?? w.counterparties.length;
  const cpShown = Math.min(50, w.counterparties.length);
  L.push("", `## Counterparties (observed transfers)`, "");
  if (cpTotal > cpShown) L.push(`The ${cpShown} most active of ${cpTotal} counterparties in the scanned range.`, "");
  L.push("| Address | In | Out | Tokens |", "|---|---|---|---|");
  for (const c of w.counterparties.slice(0, cpShown)) L.push(`| \`${c.address}\` | ${c.inCount} | ${c.outCount} | ${c.tokens.length} |`);
  L.push("", `## Limitations`, "");
  for (const l of w.limitations) L.push(`- ${l}`);
  L.push("", `---`, `Generated by ${brand.name} from ${w.source.rpcHost} at ${w.source.fetchedAt}. Schema ${w.schema}.`);
  return L.join("\n");
}

export function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
