import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import type { NormalizedRun } from "@/lib/agents/normalized";
import type { NoteStep, ToolStep } from "@/lib/agents/types";
import type { AnalysisProfile } from "@/lib/agents/analysis";
import type { Hex, TxReconstruction } from "@/lib/reconstruct/types";
import type { WalletReport } from "@/lib/reconstruct/wallet";
import { reconstructTransaction } from "@/lib/services/transaction";
import { walletReport } from "@/lib/services/wallet";
import { explorerAddressTxs } from "@/lib/services/explorer";

/**
 * On-chain evidence: a wallet's recent activity, or one transaction, read from the chain's public RPC
 * with Solace's existing chain reconstruction (lib/services), turned into the same execution model as
 * every other source: each transaction the wallet SENT is a step (succeeded or reverted, verified from
 * its receipt); token transfers it only received are notes.
 *
 * What the public RPC can show: token transfers (event logs) in a bounded block range, the wallet's
 * nonce (how many transactions it has sent, ever) and balance, and any transaction by hash. What it
 * cannot: a list of every transaction a wallet sent. Transactions that moved no token (including most
 * reverted ones) emit no transfer log and are invisible to the wallet scan. The case says so and
 * compares the nonce with what was observed.
 */
export const MAX_TX_RECONSTRUCTIONS = 8;

const short = (a: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "contract creation");

export const ONCHAIN_PROFILE: AnalysisProfile = {
  isShellStep: () => false,
  isRunError: () => false,
  isFailedStatus: () => false,
  // A wallet's activity has no end: the outcome stays unknown unless something failed.
  hasEnded: () => false,
  runNoun: "on-chain activity",
};

export function txStep(tx: TxReconstruction, seq: number): ToolStep {
  const method = tx.call.match?.name ?? (tx.call.selector ? tx.call.selector : tx.to ? "transfer" : "deploy");
  const at = tx.block.timestamp ? new Date(tx.block.timestamp * 1000).toISOString() : null;
  const top = tx.interpretations[0];
  return {
    type: "tool",
    id: tx.hash,
    seq,
    tool: "transaction",
    label: `${method} → ${short(tx.to)}`,
    target: `${method} ${tx.to ?? "(contract creation)"}`,
    input: `${method}${tx.call.match ? " (method inferred from its selector)" : ""} on ${tx.to ?? "a new contract"}, nonce ${tx.nonce}, value ${tx.value} wei`,
    output: top ? `${top.summary} (interpretation, ${top.confidence} confidence)` : null,
    startedAt: at,
    finishedAt: at,
    durationMs: null,
    status: tx.status === "success" ? "succeeded" : "failed",
    failure: tx.status === "reverted" ? "Transaction reverted (receipt status 0)" : null,
    retryOf: null,
    riskFlag: null,
    actionEventId: tx.hash,
    resultEventId: tx.hash,
    actor: tx.from,
  };
}

/** What an indexer (block explorer API) listed for the wallet. Listing only: every transaction used
 *  from it is then read by hash from the RPC, so its status and sender are verified from receipts. */
export interface IndexEvidence {
  available: boolean;
  source: string;
  /** Transactions the index listed on its first page, and how many of them the wallet sent. */
  listed: number;
  sentListed: number;
  /** More pages exist. */
  more: boolean;
  reason: string | null;
}

export interface OnchainEvidence {
  wallet: WalletReport | null;
  index?: IndexEvidence | null;
  txs: TxReconstruction[];
  /** Transactions that could not be read, with the reason. */
  failed: { hash: string; reason: string }[];
}

/** Build the run of transactions `sender` sent (or all of `txs` when sender is null). */
export function onchainRun(network: NetworkId, sender: string | null, txs: TxReconstruction[], wallet: WalletReport | null, fetchedAt: string, index: IndexEvidence | null = null): NormalizedRun | null {
  const sorted = [...txs].sort((a, b) => a.block.number - b.block.number || a.position - b.position);
  const steps: ToolStep[] = [];
  const notes: NoteStep[] = [];
  let seq = 0;
  for (const tx of sorted) {
    if (!sender || tx.from.toLowerCase() === sender) steps.push(txStep(tx, seq++));
    else
      notes.push({
        type: "message",
        id: tx.hash,
        seq: seq++,
        at: tx.block.timestamp ? new Date(tx.block.timestamp * 1000).toISOString() : null,
        role: "chain",
        text: `Involved in a transaction sent by ${tx.from} (${tx.status === "success" ? "succeeded" : "reverted"}): ${tx.interpretations[0]?.summary ?? "no interpretation"}.`,
        eventId: tx.hash,
      });
  }
  if (!steps.length && !notes.length) return null;
  const times = sorted.map((t) => t.block.timestamp).filter(Boolean);
  const net = NETWORKS[network].name;
  const limitations = [
    `Read from ${net} through its public RPC. Transaction status, sender, block and time are verified from receipts; method names are inferred from 4-byte selectors (they can collide) and interpretations are inferred from logs.`,
  ];
  if (wallet) {
    if (index?.available)
      limitations.push(
        `The explorer index (${index.source}) listed ${index.listed} transaction${index.listed === 1 ? "" : "s"} involving the wallet${index.more ? " on its first page (more exist)" : ""}, ${index.sentListed} sent by it. The index is a third party: each transaction shown was re-read from the RPC, so its status and sender are verified.`,
      );
    else
      limitations.push(
        `The wallet scan covers blocks ${wallet.scan.fromBlock.toLocaleString("en-US")}–${wallet.scan.toBlock.toLocaleString("en-US")} and finds transactions through token transfer logs only. Transactions that moved no token, including most reverted ones, are not visible to it.`,
    );
    if (wallet.nonce !== null) {
      const sent = steps.length;
      limitations.push(
        `The wallet's nonce shows it has sent ${wallet.nonce.toLocaleString("en-US")} transaction${wallet.nonce === 1 ? "" : "s"} in total; ${sent} of them ${sent === 1 ? "was" : "were"} observed and reconstructed here.${wallet.nonce > sent ? " The others are outside the scanned range, moved no token, or were not reconstructed." : ""}`,
      );
    }
  }
  return {
    framework: "onchain",
    conversation: {
      id: sender ?? sorted[0]?.hash ?? "onchain",
      title: sender ? `On-chain activity of ${short(sender)}` : `Transaction ${short(sorted[0]?.hash ?? "")}`,
      executionStatus: null,
      model: null,
      repository: null,
      createdAt: times.length ? new Date(Math.min(...times) * 1000).toISOString() : null,
      updatedAt: times.length ? new Date(Math.max(...times) * 1000).toISOString() : null,
      agent: sender,
    },
    steps,
    notes,
    eventCount: sorted.length,
    unknownEventKinds: [],
    limitations,
    profile: ONCHAIN_PROFILE,
    fetchedAt,
  };
}

/**
 * A wallet's activity: the RPC scan (always), plus the explorer index when it answers (it lists every
 * transaction, including ones that moved no token). A bounded number of transactions is then
 * reconstructed from the RPC: those the wallet sent first, most recent first.
 */
export async function walletEvidence(network: NetworkId, address: Hex): Promise<OnchainEvidence> {
  const [wallet, idx] = await Promise.all([
    walletReport(network, address, { windows: 2, before: null }),
    explorerAddressTxs(network, address, null).catch((): Awaited<ReturnType<typeof explorerAddressTxs>> => ({ available: false, source: "explorer", reason: "Explorer API could not be reached." })),
  ]);
  const byTx = new Map<string, { block: number; out: boolean }>();
  const note = (h: string, block: number, out: boolean) => {
    const cur = byTx.get(h) ?? { block, out: false };
    cur.out ||= out;
    byTx.set(h, cur);
  };
  let index: IndexEvidence;
  if (idx.available) {
    const sent = idx.items.filter((t) => t.from === address.toLowerCase());
    for (const t of idx.items) note(t.hash, t.blockNumber ?? 0, t.from === address.toLowerCase());
    index = { available: true, source: idx.source, listed: idx.items.length, sentListed: sent.length, more: !!idx.nextPageParams, reason: null };
  } else index = { available: false, source: idx.source, listed: 0, sentListed: 0, more: false, reason: idx.reason };
  for (const t of wallet.transfers) note(t.txHash, t.blockNumber, t.direction !== "in");
  const hashes = [...byTx.entries()].sort((a, b) => Number(b[1].out) - Number(a[1].out) || b[1].block - a[1].block).slice(0, MAX_TX_RECONSTRUCTIONS).map(([h]) => h as Hex);
  const { txs, failed } = await reconstructAll(network, hashes);
  return { wallet, index, txs, failed };
}

export async function txEvidence(network: NetworkId, hash: Hex): Promise<OnchainEvidence> {
  const tx = await reconstructTransaction(network, hash);
  return { wallet: null, txs: [tx], failed: [] };
}

async function reconstructAll(network: NetworkId, hashes: Hex[]) {
  const txs: TxReconstruction[] = [];
  const failed: { hash: string; reason: string }[] = [];
  // Sequential: bounded upstream load on the public RPC.
  for (const h of hashes) {
    try {
      txs.push(await reconstructTransaction(network, h));
    } catch (e) {
      failed.push({ hash: h, reason: e instanceof Error ? e.message : "could not be read" });
    }
  }
  return { txs, failed };
}
