/**
 * Nomad (thenomad.website) on Robinhood Chain: the contract addresses and the pure decoders that turn
 * public chain records into Nomad evidence. No network access here; sources/nomad.ts reads the chain.
 *
 * Every constant below was checked on 2026-12-07 against Nomad's MIT-licensed source
 * (github.com/kadiri-seer/nomad: contracts/src/NomadAgents.sol, contracts/README.md,
 * apps/web/lib/accounts/chain.ts, apps/web/lib/agents/wallet.ts) AND against the chain itself
 * (code present, event topics and selectors equal to the source's signatures, all 76 Stoa swaps
 * sponsored by Nomad's paymaster re-checked against their receipts). What each decoder may claim:
 *
 *  - NomadAgents `Minted` events and `agent()`/`ownerOf()` reads are the agent token's own record: verified.
 *  - Account roles come from the account factory's `SemiModularAccountDeployed(account, owner, salt)`
 *    event: salt 0 is a creator's main Nomad account, any other salt an agent wallet (Nomad's
 *    wallet.ts: "the creator's main Nomad account is salt 0"). Verified from the event; the meaning of
 *    the salt is Nomad's convention, cited.
 *  - Who signed an operation comes from its nonce key (Modular Account V2 validation locator: entity id
 *    and flags). Entity 0 is the owner's fallback signer; any other entity is a session key, which on
 *    agent wallets Nomad installs for its runner. Derived from the operation's own calldata.
 *  - Which agent token an agent wallet belongs to is NOT recorded on-chain (the package hash of an
 *    account-created agent is the keccak256 of its whole set-up, which is not public). Solace links them
 *    only by inference: the wallet's salt is the creation time in milliseconds (wallet.ts newSalt) and
 *    the token is minted by the same owner's main account moments later. See linkWalletToMint.
 */
import { decodeAbiParameters, decodeEventLog, decodeFunctionData, parseAbi, toEventSelector, type Hex } from "viem";

export const NOMAD = {
  /** NomadAgents (ERC-721 "Nomad Agents", NOMADAGENT). Deployed in block 121,600,350 (its OwnershipTransferred event). */
  agents: "0x3f122ea365e4b6b576d859fdf70b17080290bb4f",
  /** NomadPaymaster (ERC-4337 v0.7). Deployed in block 121,600,372. */
  paymaster: "0x9378d47a2e4a1bdb3d03a0828b762f9ada4cb8b7",
  /** The $NOMAD token. */
  token: "0x14c0a77e792f6c9818888630e95c50cf3b48c979",
  /** Nomad's treasury (owner of both contracts; receives fees and credit top-ups). */
  treasury: "0xe4862b7605f0cd66796f5d1a9cc936462642b515",
  /** ERC-4337 EntryPoint v0.7 (the paymaster's EntryPoint, per Nomad's contracts/README.md). */
  entryPoint: "0x0000000071727de22e5e9d8baf0edac6f37da032",
  /** Alchemy's Modular Account V2 factory, which deployed every account Nomad's paymaster sponsored. */
  accountFactory: "0x00000000000017c61b5bee81050ec8efc9c6fecd",
  /** Stoa's swap router (Nomad's apps/web/lib/accounts/chain.ts STOA_ROUTER). */
  stoaRouter: "0x2f2804fad735a38015650f32f95ad5e08d6b3ee5",
  /** USDG, the dollar token Nomad's agents trade against. */
  usdg: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  /** No Nomad contract existed before this block, so log scans start here. */
  firstBlock: 121_600_350,
  /** Robinhood Chain mainnet only. */
  chainId: 4663,
} as const;

/** Tokens named without a lookup. Others are named by their own symbol() when it answers. */
export const KNOWN_TOKENS: Record<string, { symbol: string; decimals: number }> = {
  [NOMAD.usdg]: { symbol: "USDG", decimals: 6 },
  [NOMAD.token]: { symbol: "NOMAD", decimals: 18 },
  "0x0bd7d308f8e1639fab988df18a8011f41eacad73": { symbol: "WETH", decimals: 18 },
};

export const TOPICS = {
  /** Minted(uint256 indexed id, address indexed creator, bytes32 indexed packageHash, string name, string uri, uint256 price, uint256 fee, uint256 burned) */
  minted: "0x50d2e7463829140042f43310556a8ec82ac7f4b8f63c346c71bcf60d7c05137e",
  /** SemiModularAccountDeployed(address indexed account, address indexed owner, uint256 salt) */
  accountDeployed: "0xd32049610f0cd3babd266cf338d726cc8c34c8ff97356c0f33c13fa59962ac92",
  /** UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed) */
  userOperation: "0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f",
  /** UserOperationRevertReason(bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason) */
  userOperationRevert: "0x1c4fada7374c0a9ee8841fc38afe82932dc0f8e69012e927f061a8bae611a201",
  /** BeforeExecution(): the EntryPoint emits it once, after validating every operation and before executing the first. */
  beforeExecution: toEventSelector("event BeforeExecution()"),
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  /** Stoa router's swap event (unnamed in public sources). Layout checked on 76 swaps: tokenIn, tokenOut, amountIn, amountOut, ... */
  stoaSwap: "0x2bbce25631e8fa58",
} as const;

const ABI = {
  minted: parseAbi(["event Minted(uint256 indexed id, address indexed creator, bytes32 indexed packageHash, string name, string uri, uint256 price, uint256 fee, uint256 burned)"]),
  accountDeployed: parseAbi(["event SemiModularAccountDeployed(address indexed account, address indexed owner, uint256 salt)"]),
  userOperation: parseAbi(["event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"]),
  handleOps: parseAbi([
    "struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }",
    "function handleOps(PackedUserOperation[] ops, address beneficiary)",
  ]),
  account: parseAbi(["struct Call { address target; uint256 value; bytes data; }", "function execute(address target, uint256 value, bytes data)", "function executeBatch(Call[] calls)"]),
  /** Nomad's wallet.ts SESSION_FUNCTIONS.stoaSwap. Field names are Solace's reading of 76 real swaps, not Stoa's. */
  swap: parseAbi(["function swap((address tokenIn, address tokenOut, address via, (address pool, bool flag) hop1, (address pool, bool flag) hop2, uint256 amountIn, uint256 minOut, address recipient, uint256 deadline, address referrer) p)"]),
  erc20: parseAbi(["function approve(address spender, uint256 amount)", "function transfer(address to, uint256 amount)"]),
  agentsMint: parseAbi(["function mint(string name, bytes32 packageHash, string uri, uint256 price, uint256 maxFee)"]),
  agentView: parseAbi([
    "struct Agent { address creator; uint64 mintedAt; bytes32 packageHash; uint256 price; uint256 copies; string name; string uri; }",
    "function agent(uint256 id) view returns (Agent)",
    "function ownerOf(uint256 id) view returns (address)",
    "function totalMinted() view returns (uint256)",
  ]),
};
export const NOMAD_ABI = ABI;

const lc = (a: string) => a.toLowerCase();
const addrTopic = (t: string) => lc(`0x${t.slice(26)}`);
export const topicOfAddress = (a: string) => `0x${"0".repeat(24)}${lc(a).slice(2)}`;
export const topicOfUint = (n: bigint | string | number) => `0x${BigInt(n).toString(16).padStart(64, "0")}`;

export interface RawLog { address: string; topics: string[]; data: string; transactionHash: string; blockNumber: string; logIndex?: string }
export interface RawTx { hash: string; from: string; to: string | null; input: string; blockNumber: string }
export interface RawReceipt { transactionHash: string; status: string; blockNumber: string; logs: RawLog[] }

// ------------------------------------------------------------------ agent tokens

export interface NomadMint {
  tokenId: string;
  creator: string;
  packageHash: string;
  name: string;
  uri: string;
  priceWei: string;
  feeWei: string;
  burnedWei: string;
  txHash: string;
  block: number;
}

export function decodeMinted(l: RawLog): NomadMint {
  if (lc(l.address) !== NOMAD.agents || l.topics[0] !== TOPICS.minted) throw new Error("Not a NomadAgents Minted event.");
  const e = decodeEventLog({ abi: ABI.minted, data: l.data as Hex, topics: l.topics as [Hex, ...Hex[]] });
  const a = e.args;
  return { tokenId: a.id.toString(), creator: lc(a.creator), packageHash: a.packageHash, name: a.name, uri: a.uri, priceWei: a.price.toString(), feeWei: a.fee.toString(), burnedWei: a.burned.toString(), txHash: lc(l.transactionHash), block: parseInt(l.blockNumber, 16) };
}

// ------------------------------------------------------------------ accounts

export interface NomadAccount {
  address: string;
  /** The account's owner (signer) when it was deployed: the creator's Google (Privy) wallet. */
  owner: string;
  salt: string;
  /** salt 0: the creator's main Nomad account; any other salt: an agent wallet (Nomad's convention). */
  role: "main" | "agent";
  /** Agent wallets only: when the wallet was set up, from its salt (Date.now() * 1000 + random). */
  createdAt: string | null;
  deployTx: string;
  deployBlock: number;
}

export function decodeAccountDeployed(l: RawLog): NomadAccount {
  if (lc(l.address) !== NOMAD.accountFactory || l.topics[0] !== TOPICS.accountDeployed) throw new Error("Not a SemiModularAccountDeployed event from the account factory.");
  const e = decodeEventLog({ abi: ABI.accountDeployed, data: l.data as Hex, topics: l.topics as [Hex, ...Hex[]] });
  const salt = e.args.salt;
  const ms = salt === 0n ? null : Number(salt / 1000n);
  // Only a plausible time (2020–2100) is read as one; anything else is reported as unknown.
  const createdAt = ms !== null && ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? new Date(ms).toISOString() : null;
  return { address: lc(e.args.account), owner: lc(e.args.owner), salt: salt.toString(), role: salt === 0n ? "main" : "agent", createdAt, deployTx: lc(l.transactionHash), deployBlock: parseInt(l.blockNumber, 16) };
}

/**
 * Which minted token an agent wallet was created for: inferred, never verified. Nomad sets the wallet
 * up in the browser (salt = time in ms), then the creator's main account mints the token, and Nomad
 * registers the two together off-chain. A match needs a mint by the same owner's main account at most
 * `windowSec` after the salt time, and no other mint by that account inside the window.
 */
export function linkWalletToMint(wallet: NomadAccount, mintsByMain: NomadMint[], blockTime: (block: number) => number | null, windowSec = 300): { mint: NomadMint; deltaSec: number; confidence: "high" | "medium" } | { mint: null; reason: string } {
  if (wallet.role !== "agent" || !wallet.createdAt) return { mint: null, reason: "Not an agent wallet with a creation time in its salt." };
  const created = Date.parse(wallet.createdAt) / 1000;
  const near = mintsByMain
    .map((m) => ({ m, t: blockTime(m.block) }))
    .filter((x): x is { m: NomadMint; t: number } => x.t !== null && x.t - created >= -5 && x.t - created <= windowSec)
    .sort((a, b) => a.t - b.t);
  if (!near.length) return { mint: null, reason: `No token was minted by the owner's main account within ${windowSec} seconds after this wallet was set up.` };
  const deltaSec = Math.round(near[0].t - created);
  return { mint: near[0].m, deltaSec, confidence: near.length === 1 && deltaSec <= 120 ? "high" : "medium" };
}

export type WalletLink = ReturnType<typeof linkWalletToMint>;

/**
 * Link all of one owner's agent wallets at once. A token that two or more wallets would each link to is
 * linked to none of them (Solace cannot tell which wallet is the token's), whether the investigation
 * started from the token or from one of the wallets. `claimants` lists, per token id, every wallet whose
 * nearest following mint it is.
 */
export function linkOwnerWallets(wallets: NomadAccount[], mintsByMain: NomadMint[], blockTime: (block: number) => number | null): { byWallet: Map<string, WalletLink>; claimants: Map<string, NomadAccount[]> } {
  const raw = wallets.filter((w) => w.role === "agent").map((w) => ({ w, l: linkWalletToMint(w, mintsByMain, blockTime) }));
  const claimants = new Map<string, NomadAccount[]>();
  for (const { w, l } of raw) if (l.mint) claimants.set(l.mint.tokenId, [...(claimants.get(l.mint.tokenId) ?? []), w]);
  const byWallet = new Map<string, WalletLink>();
  for (const { w, l } of raw) {
    const n = l.mint ? claimants.get(l.mint.tokenId)!.length : 0;
    byWallet.set(w.address, l.mint && n > 1 ? { mint: null, reason: `${n} agent wallets of this owner were set up just before token #${l.mint.tokenId} was minted, so Solace cannot tell which one belongs to it.` } : l);
  }
  return { byWallet, claimants };
}

// ------------------------------------------------------------------ sponsored operations

export type Signer = "owner" | "session-key" | "session-key-install";

/** Modular Account V2 nonce key: [ ... | entityId (32 bits) | flags (8 bits) ]; flag 2 = deferred action (installs a validation). */
export function signerOf(nonce: bigint): { signer: Signer; entityId: number } {
  const key = nonce >> 64n;
  const entityId = Number((key >> 8n) & 0xffffffffn);
  const flags = Number(key & 0xffn);
  if (entityId === 0) return { signer: "owner", entityId };
  return { signer: flags & 2 ? "session-key-install" : "session-key", entityId };
}

export interface TokenMove { token: string; from: string; to: string; amount: string }

export interface SwapCheck {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  minOut: string;
  /**
   * What the recipient received from the router, read from this swap's own Transfer logs (see `evidence`).
   * Null when the swap's logs could not be told apart from another swap's. Meaningless when the operation
   * failed: its transfers were undone.
   */
  received: string | null;
  recipient: string;
  /** What the account paid the router, from this swap's own Transfer logs. Null as for `received`. */
  paid: string | null;
  recipientIsAccount: boolean;
  /** paid == amountIn, received >= minOut, and the router's own event reports the same tokens, amounts and recipient. */
  consistent: boolean;
  routerEventMatches: boolean | null;
  /**
   * Which receipt logs this swap was checked against. Stoa's router emits one swap event at the end of each
   * swap (seen on all 76 of Nomad's swaps), so with one event per swap call the logs are cut there:
   *  - "own-logs": the logs after the previous swap's router event, up to and including this swap's own;
   *  - "whole-operation": the operation's only swap, checked against all of the operation's logs;
   *  - "unattributable": several swaps whose router events are missing or out of step with the calls, so
   *    no amount is attributed to any one of them (and none is merged across them).
   */
  evidence: "own-logs" | "whole-operation" | "unattributable";
  /** The router event this swap was matched to, with the amounts it reports. */
  routerEvent: { logIndex: number | null; amountIn: string; amountOut: string } | null;
}

export type CallKind = "stoa-swap" | "approve" | "transfer" | "eth-transfer" | "nomad-mint" | "empty-call" | "other";
export interface NomadCall {
  kind: CallKind;
  target: string;
  selector: string;
  /** ETH sent with the call, in wei (from the calldata; native ETH leaves no log). */
  valueWei: string;
  spender?: string;
  to?: string;
  amount?: string;
  swap?: SwapCheck;
  mint?: { name: string; packageHash: string };
}

export interface NomadOp {
  txHash: string;
  block: number;
  userOpHash: string;
  sender: string;
  signer: Signer;
  entityId: number;
  /** The EntryPoint's verdict for this operation (UserOperationEvent.success). */
  success: boolean;
  actualGasCostWei: string;
  /** Deployed the account in this operation (initCode). */
  deploysAccount: boolean;
  calls: NomadCall[];
  /** ERC-20 transfers into or out of the account in this operation's part of the receipt. */
  moves: TokenMove[];
  revertReason: string | null;
}

/**
 * Decode the first operation `account` sent in an EntryPoint v0.7 handleOps transaction (see
 * decodeSponsoredOps). Returns null when the transaction holds no operation from the account sponsored
 * by Nomad's paymaster (so a stray hash cannot be passed off as Nomad activity).
 */
export function decodeSponsoredOp(tx: RawTx, receipt: RawReceipt, account: string): NomadOp | null {
  return decodeSponsoredOps(tx, receipt, account)[0] ?? null;
}

/**
 * Every operation `account` sent in an EntryPoint v0.7 handleOps transaction that Nomad's paymaster paid
 * for, each checked against its own part of the receipt. A bundle can hold several operations of one
 * account (consecutive nonces): each UserOperationEvent is matched to its operation by sender AND nonce,
 * never by position, so no operation is decoded twice or attributed another's logs.
 */
export function decodeSponsoredOps(tx: RawTx, receipt: RawReceipt, account: string): NomadOp[] {
  const acc = lc(account);
  if (!tx.to || lc(tx.to) !== NOMAD.entryPoint) return [];
  let ops: readonly { sender: string; nonce: bigint; initCode: Hex; callData: Hex; paymasterAndData: Hex }[];
  try {
    ops = decodeFunctionData({ abi: ABI.handleOps, data: tx.input as Hex }).args[0];
  } catch {
    return [];
  }
  // The receipt's logs, cut into each operation's part: execution starts after BeforeExecution (the logs
  // before it belong to validation, e.g. account deployment and paymaster deposits), and each operation's
  // logs end with its UserOperationEvent.
  const start = receipt.logs.findIndex((l) => lc(l.address) === NOMAD.entryPoint && l.topics[0] === TOPICS.beforeExecution);
  const parts: { event: RawLog; logs: RawLog[] }[] = [];
  let cur: RawLog[] = [];
  for (const l of receipt.logs.slice(start + 1)) {
    if (lc(l.address) === NOMAD.entryPoint && l.topics[0] === TOPICS.userOperation) {
      parts.push({ event: l, logs: cur });
      cur = [];
    } else cur.push(l);
  }
  const out: NomadOp[] = [];
  for (const part of parts) {
    if (addrTopic(part.event.topics[2]) !== acc || addrTopic(part.event.topics[3]) !== NOMAD.paymaster) continue;
    const ev = decodeEventLog({ abi: ABI.userOperation, data: part.event.data as Hex, topics: part.event.topics as [Hex, ...Hex[]] }).args;
    const op = ops.find((o) => lc(o.sender) === acc && o.nonce === ev.nonce);
    if (!op || !lc(op.paymasterAndData).startsWith(NOMAD.paymaster)) continue;
    const moves: TokenMove[] = part.logs
      .filter((l) => l.topics[0] === TOPICS.transfer && l.topics.length === 3)
      .map((l) => ({ token: lc(l.address), from: addrTopic(l.topics[1]), to: addrTopic(l.topics[2]), amount: BigInt(l.data).toString() }));
    const revertLog = receipt.logs.find((l) => l.topics[0] === TOPICS.userOperationRevert && l.topics[1] === ev.userOpHash);
    out.push({
      txHash: lc(tx.hash),
      block: parseInt(receipt.blockNumber, 16),
      userOpHash: ev.userOpHash,
      sender: acc,
      ...signerOf(op.nonce),
      success: ev.success,
      actualGasCostWei: ev.actualGasCost.toString(),
      deploysAccount: op.initCode !== "0x",
      calls: decodeCalls(op.callData, acc, part.logs),
      moves: moves.filter((m) => m.from === acc || m.to === acc),
      revertReason: revertLog ? revertLog.data.slice(0, 200) : null,
    });
  }
  return out;
}

function decodeCalls(callData: Hex, account: string, logs: RawLog[]): NomadCall[] {
  // An operation that only deploys the account carries no call.
  if (callData === "0x") return [];
  let calls: { target: string; value: bigint; data: Hex }[];
  try {
    const d = decodeFunctionData({ abi: ABI.account, data: callData });
    calls = d.functionName === "execute" ? [{ target: d.args[0], value: d.args[1], data: d.args[2] }] : d.args[0].map((c) => ({ target: c.target, value: c.value, data: c.data }));
  } catch {
    return [{ kind: "other", target: "", selector: callData.slice(0, 10), valueWei: "0" }];
  }
  // One segment of logs per swap call, cut at each router swap event (see SwapCheck.evidence).
  const isSwap = (c: { target: string; data: Hex }) => lc(c.target) === NOMAD.stoaRouter && c.data.slice(0, 10) === "0x8ccfa2ca";
  const swapCount = calls.filter(isSwap).length;
  const routerAt = logs.flatMap((l, i) => (isRouterSwapEvent(l) ? [i] : []));
  const segments: { logs: RawLog[]; evidence: SwapCheck["evidence"] }[] = [];
  if (swapCount > 0 && routerAt.length === swapCount) routerAt.forEach((at, i) => segments.push({ logs: logs.slice(i ? routerAt[i - 1] + 1 : 0, at + 1), evidence: "own-logs" }));
  else for (let i = 0; i < swapCount; i++) segments.push({ logs, evidence: swapCount === 1 ? "whole-operation" : "unattributable" });
  let swapNo = 0;
  return calls.map(({ target, value, data }): NomadCall => {
    const t = lc(target);
    const selector = data.slice(0, 10);
    const base = { target: t, selector, valueWei: value.toString() };
    // No calldata: a plain ETH send when it carries value, otherwise a call that does nothing visible.
    if (data === "0x") return value > 0n ? { kind: "eth-transfer", ...base, to: t, amount: value.toString() } : { kind: "empty-call", ...base };
    try {
      if (isSwap({ target: t, data })) {
        const seg = segments[swapNo++];
        return { kind: "stoa-swap", ...base, swap: checkSwap(data, account, seg.logs, seg.evidence) };
      }
      if (t === NOMAD.agents && selector === "0xa4db8a1d") {
        const a = decodeFunctionData({ abi: ABI.agentsMint, data }).args;
        return { kind: "nomad-mint", ...base, mint: { name: a[0], packageHash: a[1] } };
      }
      if (selector === "0x095ea7b3") {
        const a = decodeFunctionData({ abi: ABI.erc20, data }).args as readonly [string, bigint];
        return { kind: "approve", ...base, spender: lc(a[0]), amount: a[1].toString() };
      }
      if (selector === "0xa9059cbb") {
        const a = decodeFunctionData({ abi: ABI.erc20, data }).args as readonly [string, bigint];
        return { kind: "transfer", ...base, to: lc(a[0]), amount: a[1].toString() };
      }
    } catch {
      /* fall through: an undecodable call is reported as "other" */
    }
    return { kind: "other", ...base };
  });
}

const isRouterSwapEvent = (l: RawLog) => lc(l.address) === NOMAD.stoaRouter && !!l.topics[0]?.startsWith(TOPICS.stoaSwap);
const transfersIn = (logs: RawLog[]): TokenMove[] =>
  logs
    .filter((l) => l.topics[0] === TOPICS.transfer && l.topics.length === 3)
    .map((l) => ({ token: lc(l.address), from: addrTopic(l.topics[1]), to: addrTopic(l.topics[2]), amount: BigInt(l.data).toString() }));

function checkSwap(data: Hex, account: string, logs: RawLog[], evidence: SwapCheck["evidence"]): SwapCheck {
  const p = decodeFunctionData({ abi: ABI.swap, data }).args[0];
  const tokenIn = lc(p.tokenIn), tokenOut = lc(p.tokenOut), recipient = lc(p.recipient);
  const base = { tokenIn, tokenOut, recipient, amountIn: p.amountIn.toString(), minOut: p.minOut.toString(), recipientIsAccount: recipient === account, evidence };
  // Several swaps whose logs cannot be told apart: no amount is attributed, and nothing is summed across them.
  if (evidence === "unattributable") return { ...base, paid: null, received: null, consistent: false, routerEventMatches: null, routerEvent: null };
  const moves = transfersIn(logs);
  const sum = (f: (m: TokenMove) => boolean) => moves.filter(f).reduce((a, m) => a + BigInt(m.amount), 0n);
  const paid = sum((m) => m.token === tokenIn && m.from === account && m.to === NOMAD.stoaRouter);
  const received = sum((m) => m.token === tokenOut && m.from === NOMAD.stoaRouter && m.to === recipient);
  // With its own logs, the swap's event is the segment's last log. For the only swap of an operation, the
  // event naming the same tokens and input amount. With router events present but none for it: no match.
  let routerEventMatches: boolean | null = null;
  let routerEvent: SwapCheck["routerEvent"] = null;
  const evs = logs.filter(isRouterSwapEvent);
  const candidates = evidence === "own-logs" ? evs.slice(-1) : evs;
  if (candidates.length) {
    routerEventMatches = false;
    for (const ev of candidates) {
      try {
        const [ti, to, ai, ao] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }], ev.data as Hex);
        if (evidence === "whole-operation" && !(lc(ti) === tokenIn && lc(to) === tokenOut && ai === p.amountIn)) continue;
        routerEvent = { logIndex: ev.logIndex ? parseInt(ev.logIndex, 16) : null, amountIn: ai.toString(), amountOut: ao.toString() };
        const eventRecipient = ev.topics[2] ? addrTopic(ev.topics[2]) : recipient;
        routerEventMatches = lc(ti) === tokenIn && lc(to) === tokenOut && ai === p.amountIn && ao === received && eventRecipient === recipient;
        break;
      } catch {
        /* not a decodable swap event */
      }
    }
  }
  return {
    ...base,
    received: received.toString(),
    paid: paid.toString(),
    consistent: paid === p.amountIn && received >= p.minOut && routerEventMatches !== false,
    routerEventMatches,
    routerEvent,
  };
}

export type OpKind = "trade" | "approval" | "agent-mint" | "transfer" | "account-setup" | "other";
/** What an operation did, in one word. Grounded in the decoded calls only. */
export function opKind(op: NomadOp): OpKind {
  const k = op.calls.map((c) => c.kind);
  if (k.includes("nomad-mint")) return "agent-mint";
  if (k.includes("stoa-swap")) return "trade";
  if (!k.length) return op.deploysAccount ? "account-setup" : "other";
  if (k.every((x) => x === "approve")) return "approval";
  if (k.every((x) => x === "transfer" || x === "eth-transfer")) return "transfer";
  return "other";
}
