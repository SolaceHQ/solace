import "server-only";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import type { NetworkId } from "@/config/chains";
import { rpc, rpcBatch } from "@/lib/chain/rpc";
import { DataSourceError } from "@/lib/chain/errors";
import {
  decodeAccountDeployed,
  decodeMinted,
  decodeSponsoredOps,
  KNOWN_TOKENS,
  linkOwnerWallets,
  NOMAD,
  NOMAD_ABI,
  TOPICS,
  topicOfAddress,
  topicOfUint,
  type NomadAccount,
  type NomadMint,
  type NomadOp,
  type RawLog,
  type RawReceipt,
  type RawTx,
} from "./nomadDecode";

/**
 * Nomad evidence from Robinhood Chain's public RPC: agent tokens, the accounts Nomad's paymaster pays
 * for, and the operations they sent. Read-only, bounded, and only from public chain records: Nomad's
 * run records (what a run considered and decided) are private to each agent's creator and are not
 * read. See nomadDecode.ts for what each record can and cannot establish.
 */

/** The public RPC answers address-filtered eth_getLogs for up to 10,000,000 blocks per query. */
const LOG_SPAN = 10_000_000;
/** Newest sponsored operations decoded per account (each needs the transaction and its receipt). */
export const MAX_OPS = 25;
/**
 * Calls per batch request. The public RPC limits by calls, not requests, and refused bursts of 20
 * transaction-and-receipt reads while recording; small batches stay within its limit.
 */
const BATCH = 6;

export interface NomadTokenMeta { symbol: string; decimals: number; known: boolean }

export interface NomadOpsEvidence {
  /** The newest MAX_OPS sponsored operations, decoded and checked against their receipts, oldest first. */
  ops: NomadOp[];
  /** Every operation Nomad's paymaster paid for this account (from EntryPoint events). */
  total: number;
  failed: { hash: string; reason: string }[];
}

export interface NomadScan { fromBlock: number; toBlock: number; logQueries: number }

export type NomadAgentEvidence =
  | {
      ok: true;
      tokenId: string;
      mint: NomadMint | null;
      /** ownerOf(id) now: who holds the token. */
      holder: string;
      /** The token's current package link (its owner can change it; the package hash never changes). */
      uri: string;
      mintedAt: string | null;
      /** The account that minted it, when the account factory deployed it (a Nomad main account). */
      creatorAccount: NomadAccount | null;
      /** The agent wallet linked to this token by inference, if any (see linkWalletToMint). */
      wallet: { account: NomadAccount; deltaSec: number; confidence: "high" | "medium" } | null;
      /** Why no wallet was linked, when none was. */
      walletNote: string | null;
      /** Agent wallets of the same owner (the creator's Google wallet), including the linked one. */
      ownerAgentWallets: number;
      ops: NomadOpsEvidence | null;
      /** Why the wallet's operations could not be read (RPC failure or rate limit), when they could not. The token evidence is kept. */
      opsError: string | null;
      blockTimes: Record<string, number>;
      tokens: Record<string, NomadTokenMeta>;
      scan: NomadScan;
    }
  | { ok: false; tokenId: string; reason: "not-minted" | "unsupported-network"; detail: string };

export interface NomadAccountEvidence {
  /** Null when the account factory did not deploy this address: it is not a Nomad account. */
  account: NomadAccount | null;
  /** Agent wallets only: the token it was set up for, by inference. Main accounts: the tokens it minted. */
  linkedMint: { mint: NomadMint; deltaSec: number; confidence: "high" | "medium" } | null;
  linkNote: string | null;
  mintedByAccount: NomadMint[];
  ops: NomadOpsEvidence | null;
  /** Why the account's operations could not be read, when they could not. The account evidence is kept. */
  opsError: string | null;
  blockTimes: Record<string, number>;
  tokens: Record<string, NomadTokenMeta>;
  scan: NomadScan;
}

// ------------------------------------------------------------------ chain access

class Scanner {
  queries = 0;
  head = 0;
  constructor(private network: NetworkId) {}
  async init() {
    this.head = parseInt(await rpc<string>(this.network, "eth_blockNumber"), 16);
    return this;
  }
  /** Address-filtered logs from Nomad's first block to the head, oldest first. */
  async logs(address: string, topics: (string | null)[]): Promise<RawLog[]> {
    const out: RawLog[] = [];
    for (let lo = NOMAD.firstBlock; lo <= this.head; lo += LOG_SPAN) {
      const hi = Math.min(this.head, lo + LOG_SPAN - 1);
      this.queries++;
      out.push(...(await rpc<RawLog[]>(this.network, "eth_getLogs", [{ address, topics, fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}` }])));
    }
    return out;
  }
  scan(): NomadScan {
    return { fromBlock: NOMAD.firstBlock, toBlock: this.head, logQueries: this.queries };
  }
}

async function accountOf(s: Scanner, address: string): Promise<NomadAccount | null> {
  const logs = await s.logs(NOMAD.accountFactory, [TOPICS.accountDeployed, topicOfAddress(address)]);
  return logs.length ? decodeAccountDeployed(logs[0]) : null;
}

/** Every account the factory deployed for this owner. All are kept: linking is local work, and a cap could hide an ambiguity. */
async function accountsOfOwner(s: Scanner, owner: string): Promise<NomadAccount[]> {
  return (await s.logs(NOMAD.accountFactory, [TOPICS.accountDeployed, null, topicOfAddress(owner)])).map(decodeAccountDeployed);
}

async function mintsBy(s: Scanner, creator: string): Promise<NomadMint[]> {
  return (await s.logs(NOMAD.agents, [TOPICS.minted, null, topicOfAddress(creator)])).map(decodeMinted);
}

async function blockTimes(network: NetworkId, blocks: number[]): Promise<Record<string, number>> {
  const uniq = [...new Set(blocks)];
  const res = await rpcBatch<{ timestamp: string } | null>(network, uniq.map((b) => ({ method: "eth_getBlockByNumber", params: [`0x${b.toString(16)}`, false] })), BATCH);
  const out: Record<string, number> = {};
  uniq.forEach((b, i) => {
    const r = res[i];
    if (r.ok && r.value) out[b] = parseInt(r.value.timestamp, 16);
  });
  return out;
}

/** The account's operations paid by Nomad's paymaster: all counted, the newest MAX_OPS decoded. */
async function sponsoredOps(network: NetworkId, s: Scanner, account: string): Promise<NomadOpsEvidence> {
  const events = await s.logs(NOMAD.entryPoint, [TOPICS.userOperation, null, topicOfAddress(account), topicOfAddress(NOMAD.paymaster)]);
  // One event per operation (its userOpHash); a transaction can carry several operations of the account.
  const uniq = [...new Map(events.map((e) => [e.topics[1], e])).values()];
  const newest = uniq.slice(-MAX_OPS);
  const want = new Set(newest.map((e) => e.topics[1]));
  const hashes = [...new Set(newest.map((e) => e.transactionHash.toLowerCase()))];
  const calls = hashes.flatMap((h) => [
    { method: "eth_getTransactionByHash", params: [h] },
    { method: "eth_getTransactionReceipt", params: [h] },
  ]);
  const res = await rpcBatch<RawTx | RawReceipt | null>(network, calls, BATCH);
  const ops: NomadOp[] = [];
  const failed: { hash: string; reason: string }[] = [];
  hashes.forEach((h, i) => {
    const t = res[2 * i], r = res[2 * i + 1];
    if (!t.ok || !r.ok || !t.value || !r.value) return void failed.push({ hash: h, reason: !t.ok ? t.error : !r.ok ? r.error : "The RPC returned nothing for it." });
    const expected = newest.filter((e) => e.transactionHash.toLowerCase() === h).length;
    const got = decodeSponsoredOps(t.value as RawTx, r.value as RawReceipt, account).filter((o) => want.has(o.userOpHash));
    ops.push(...got);
    if (got.length < expected) failed.push({ hash: h, reason: got.length ? `Only ${got.length} of the ${expected} operations of this account in it could be decoded.` : "The transaction does not hold an operation from this account paid by Nomad's paymaster." });
  });
  return { ops: ops.sort((a, b) => a.block - b.block), total: uniq.length, failed };
}

const ERC20_META = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);

/** Token names for display: known ones fixed, others by their own symbol() (a token can name itself anything). */
async function tokenMeta(network: NetworkId, ops: NomadOp[]): Promise<Record<string, NomadTokenMeta>> {
  const addrs = [...new Set(ops.flatMap((o) => [...o.moves.map((m) => m.token), ...o.calls.flatMap((c) => (c.swap ? [c.swap.tokenIn, c.swap.tokenOut] : c.kind === "approve" || c.kind === "transfer" ? [c.target] : []))]))].slice(0, 30);
  const out: Record<string, NomadTokenMeta> = {};
  const unknown = addrs.filter((a) => !KNOWN_TOKENS[a]);
  for (const a of addrs) if (KNOWN_TOKENS[a]) out[a] = { ...KNOWN_TOKENS[a], known: true };
  if (!unknown.length) return out;
  const res = await rpcBatch<string>(network, unknown.flatMap((a) => [
    { method: "eth_call", params: [{ to: a, data: encodeFunctionData({ abi: ERC20_META, functionName: "symbol" }) }, "latest"] },
    { method: "eth_call", params: [{ to: a, data: encodeFunctionData({ abi: ERC20_META, functionName: "decimals" }) }, "latest"] },
  ]), BATCH);
  unknown.forEach((a, i) => {
    try {
      const sym = res[2 * i].ok ? String(decodeFunctionResult({ abi: ERC20_META, functionName: "symbol", data: (res[2 * i] as { value: Hex }).value })) : null;
      const dec = res[2 * i + 1].ok ? Number(decodeFunctionResult({ abi: ERC20_META, functionName: "decimals", data: (res[2 * i + 1] as { value: Hex }).value })) : null;
      if (sym !== null && dec !== null) out[a] = { symbol: sym.replace(/[^\x20-\x7e]/g, "").slice(0, 16) || "?", decimals: dec, known: false };
    } catch {
      /* unnamed: shown by address */
    }
  });
  return out;
}

function supported(network: NetworkId) {
  return network === "mainnet";
}

// ------------------------------------------------------------------ entry points

export async function nomadAgentEvidence(network: NetworkId, tokenId: string): Promise<NomadAgentEvidence> {
  if (!supported(network)) return { ok: false, tokenId, reason: "unsupported-network", detail: "Nomad's contracts are on Robinhood Chain mainnet only." };
  const s = await new Scanner(network).init();
  const call = (fn: "agent" | "ownerOf") => ({ method: "eth_call", params: [{ to: NOMAD.agents, data: encodeFunctionData({ abi: NOMAD_ABI.agentView, functionName: fn, args: [BigInt(tokenId)] }) }, "latest"] });
  const [agentRes, ownerRes] = await rpcBatch<Hex>(network, [call("agent"), call("ownerOf")]);
  if (!agentRes.ok || !ownerRes.ok) {
    const msg = !agentRes.ok ? agentRes.error : !ownerRes.ok ? ownerRes.error : "";
    if (/revert/i.test(msg)) return { ok: false, tokenId, reason: "not-minted", detail: `NomadAgents has no token #${tokenId} (the contract reverts for it).` };
    throw new DataSourceError("UPSTREAM_ERROR", `NomadAgents could not be read: ${msg}`, "NomadAgents contract");
  }
  const a = decodeFunctionResult({ abi: NOMAD_ABI.agentView, functionName: "agent", data: agentRes.value });
  const holder = String(decodeFunctionResult({ abi: NOMAD_ABI.agentView, functionName: "ownerOf", data: ownerRes.value })).toLowerCase();
  const mintLog = (await s.logs(NOMAD.agents, [TOPICS.minted, topicOfUint(tokenId)]))[0];
  const mint = mintLog ? decodeMinted(mintLog) : null;
  const creator = a.creator.toLowerCase();
  const creatorAccount = await accountOf(s, creator);
  let wallet: Extract<NomadAgentEvidence, { ok: true }>["wallet"] = null;
  let walletNote: string | null = null;
  let ownerAgentWallets = 0;
  const times: Record<string, number> = {};
  if (!creatorAccount) walletNote = "The token was minted by an address the Nomad account factory did not deploy, so no Nomad agent wallet can be associated with it.";
  else if (creatorAccount.role !== "main") walletNote = "The token was minted by an agent wallet, not a creator's main account; Solace does not associate a wallet with it.";
  else {
    const wallets = (await accountsOfOwner(s, creatorAccount.owner)).filter((w) => w.role === "agent");
    ownerAgentWallets = wallets.length;
    const mints = await mintsBy(s, creator);
    Object.assign(times, await blockTimes(network, mints.map((m) => m.block)));
    const { byWallet, claimants } = linkOwnerWallets(wallets, mints, (b) => times[b] ?? null);
    const claims = claimants.get(tokenId) ?? [];
    const l = claims.length === 1 ? byWallet.get(claims[0].address) : undefined;
    if (l?.mint) wallet = { account: claims[0], deltaSec: l.deltaSec, confidence: l.confidence };
    else if (claims.length > 1) walletNote = `${claims.length} agent wallets of this owner were set up just before this token was minted, so Solace cannot tell which one belongs to it.`;
    else walletNote = wallets.length ? `None of the owner's ${wallets.length} agent wallets was set up just before this token was minted. It may be an uploaded agent package (no hosted wallet), or its wallet has not been deployed yet (wallets are deployed with their first operation).` : "The owner has no deployed agent wallet. The token may be an uploaded agent package, or its wallet has not been deployed yet.";
  }
  if (mint) Object.assign(times, await blockTimes(network, [mint.block]));
  // The wallet's operations are a separate, heavier read: if the RPC fails or rate-limits here, the token,
  // creator and wallet evidence above is still returned, with the failure stated.
  let ops: NomadOpsEvidence | null = null;
  let opsError: string | null = null;
  let tokens: Record<string, NomadTokenMeta> = {};
  if (wallet) {
    try {
      ops = await sponsoredOps(network, s, wallet.account.address);
      Object.assign(times, await blockTimes(network, ops.ops.map((o) => o.block)));
      tokens = await tokenMeta(network, ops.ops);
    } catch (e) {
      if (!ops) opsError = errMessage(e);
    }
  }
  return {
    ok: true,
    tokenId,
    mint,
    holder,
    uri: a.uri,
    mintedAt: a.mintedAt ? new Date(Number(a.mintedAt) * 1000).toISOString() : null,
    creatorAccount,
    wallet,
    walletNote,
    ownerAgentWallets,
    ops,
    opsError,
    blockTimes: times,
    tokens,
    scan: s.scan(),
  };
}

/** A safe one-line reason: DataSourceError messages are fixed public text; anything else is not echoed. */
function errMessage(e: unknown): string {
  return e instanceof DataSourceError ? e.message : "The RPC request failed.";
}

export async function nomadAccountEvidence(network: NetworkId, address: string): Promise<NomadAccountEvidence> {
  const s = await new Scanner(network).init();
  const empty = { linkedMint: null, linkNote: null, mintedByAccount: [], ops: null, opsError: null, blockTimes: {}, tokens: {} };
  if (!supported(network)) return { account: null, ...empty, scan: s.scan() };
  const account = await accountOf(s, address.toLowerCase());
  if (!account) return { account: null, ...empty, scan: s.scan() };
  const times: Record<string, number> = {};
  let linkedMint: NomadAccountEvidence["linkedMint"] = null;
  let linkNote: string | null = null;
  let mintedByAccount: NomadMint[] = [];
  if (account.role === "main") mintedByAccount = await mintsBy(s, account.address);
  else {
    const owned = await accountsOfOwner(s, account.owner);
    const main = owned.find((x) => x.role === "main");
    if (!main) linkNote = "The owner's main Nomad account was not found, so no agent token can be associated with this wallet.";
    else {
      const mints = await mintsBy(s, main.address);
      Object.assign(times, await blockTimes(network, mints.map((m) => m.block)));
      // Linked together with the owner's other wallets, so a token two wallets would claim goes to neither
      // (the same rule as when the investigation starts from the token).
      const wallets = owned.some((w) => w.address === account.address) ? owned : [...owned, account];
      const l = linkOwnerWallets(wallets, mints, (b) => times[b] ?? null).byWallet.get(account.address)!;
      if (l.mint) linkedMint = l;
      else linkNote = l.reason;
    }
  }
  let ops: NomadOpsEvidence | null = null;
  let opsError: string | null = null;
  let tokens: Record<string, NomadTokenMeta> = {};
  try {
    ops = await sponsoredOps(network, s, account.address);
    Object.assign(times, await blockTimes(network, ops.ops.map((o) => o.block)));
    tokens = await tokenMeta(network, ops.ops);
  } catch (e) {
    if (!ops) opsError = errMessage(e);
  }
  return { account, linkedMint, linkNote, mintedByAccount, ops, opsError, blockTimes: times, tokens, scan: s.scan() };
}
