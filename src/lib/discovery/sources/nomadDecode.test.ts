import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { decodeAccountDeployed, decodeMinted, decodeSponsoredOp, decodeSponsoredOps, linkOwnerWallets, linkWalletToMint, NOMAD, NOMAD_ABI, opKind, signerOf, topicOfAddress, TOPICS, type NomadAccount, type NomadMint, type RawLog, type RawReceipt, type RawTx } from "./nomadDecode";

/**
 * Real Robinhood Chain records (recorded from the public RPC during Nomad validation): 13 operations that
 * Nomad's paymaster paid for, one of each kind seen across all 120 such operations, and the 14 Minted logs.
 */
interface Fx {
  ops: { name: string; sender: string; blockTime: number; independent: { nonceKey: string; init: boolean; success: boolean; calls: { to: string; selector: string; valueWei: string }[] }; tx: RawTx; receipt: RawReceipt }[];
  mintedLogs: RawLog[];
}
const fx = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "nomad-ops.json"), "utf8")) as Fx;
const byName = (n: string) => {
  const o = fx.ops.find((x) => x.name === n)!;
  return { o, op: decodeSponsoredOp(o.tx, o.receipt, o.sender)! };
};
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const NOMAD_TOKEN = "0x14c0a77e792f6c9818888630e95c50cf3b48c979";

describe("Nomad sponsored operations (real transactions)", () => {
  it("decodes every recorded operation and agrees with an independent decoding of its calldata", () => {
    expect(fx.ops.length).toBeGreaterThanOrEqual(10);
    for (const o of fx.ops) {
      const op = decodeSponsoredOp(o.tx, o.receipt, o.sender);
      expect(op, o.name).not.toBeNull();
      expect(op!.sender).toBe(o.sender);
      expect(op!.success).toBe(o.independent.success);
      expect(op!.deploysAccount).toBe(o.independent.init);
      // Same calls, in order, as the separately decoded calldata.
      const calls = op!.calls.map((c) => ({ to: c.target, selector: c.selector, valueWei: c.valueWei }));
      expect(calls, o.name).toEqual(o.independent.calls);
      // The signer comes from the nonce key, which the independent decoding read too.
      const nonce = BigInt(`0x${o.independent.nonceKey}`) << 64n;
      expect(op!.signer).toBe(signerOf(nonce).signer);
    }
  });

  it("returns nothing for an account that is not the operation's sender", () => {
    const { o } = byName("runner-buy");
    expect(decodeSponsoredOp(o.tx, o.receipt, "0x0000000000000000000000000000000000000001")).toBeNull();
  });

  it("classifies by what the calls do, not by who paid the gas", () => {
    const kinds = Object.fromEntries(fx.ops.map((o) => [o.name, opKind(decodeSponsoredOp(o.tx, o.receipt, o.sender)!)]));
    expect(kinds).toEqual({
      funding: "transfer",
      "mint-with-swap": "agent-mint",
      "mint-plain": "agent-mint",
      "mint-approve": "agent-mint",
      "main-sell": "trade",
      "install-trade": "trade",
      "runner-buy": "trade",
      "runner-sell": "trade",
      withdrawal: "transfer",
      "install-approve0": "approval",
      "eth-send": "transfer",
      "agent-owner-deploy-transfer": "transfer",
      "treasury-topup": "trade",
    });
  });

  it("tells the owner's operations from the runner's session key, including the key's installation", () => {
    expect(byName("withdrawal").op.signer).toBe("owner");
    expect(byName("runner-buy").op.signer).toBe("session-key");
    expect(byName("runner-sell").op.signer).toBe("session-key");
    expect(byName("install-trade").op.signer).toBe("session-key-install");
    expect(byName("install-approve0").op.signer).toBe("session-key-install");
    expect(signerOf(0n)).toEqual({ signer: "owner", entityId: 0 });
  });

  it("checks each swap against its receipt: amount paid, minimum received and the router's own event", () => {
    for (const n of ["main-sell", "install-trade", "runner-buy", "runner-sell", "treasury-topup", "mint-with-swap"]) {
      const sw = byName(n).op.calls.find((c) => c.swap)!.swap!;
      expect(sw.paid, n).toBe(sw.amountIn);
      expect(BigInt(sw.received!) >= BigInt(sw.minOut), n).toBe(true);
      expect(sw.evidence, n).toBe("own-logs");
      expect(sw.routerEvent?.amountIn, n).toBe(sw.amountIn);
      expect(sw.routerEventMatches, n).toBe(true);
      expect(sw.consistent, n).toBe(true);
    }
    const buy = byName("runner-buy").op.calls.find((c) => c.swap)!.swap!;
    expect(buy.tokenIn).toBe(USDG);
    expect(buy.recipientIsAccount).toBe(true);
    expect(byName("runner-sell").op.calls.find((c) => c.swap)!.swap!.tokenOut).toBe(USDG);
  });

  it("a main account's NOMAD → USDG swap pays Nomad's treasury, not the account", () => {
    const sw = byName("treasury-topup").op.calls.find((c) => c.swap)!.swap!;
    expect([sw.tokenIn, sw.tokenOut]).toEqual([NOMAD_TOKEN, USDG]);
    expect(sw.recipient).toBe(NOMAD.treasury);
    expect(sw.recipientIsAccount).toBe(false);
  });

  it("a call with no data that carries ETH is an ETH send, not an account set-up", () => {
    const { op } = byName("eth-send");
    expect(op.deploysAccount).toBe(true);
    expect(op.calls).toEqual([expect.objectContaining({ kind: "eth-transfer", to: "0x443691911139e742818eb82cd10c76a0d25d0792", amount: "100000000000000", valueWei: "100000000000000" })]);
  });

  it("an install operation's zero approval moves no tokens", () => {
    const { op } = byName("install-approve0");
    expect(op.calls).toEqual([expect.objectContaining({ kind: "approve", spender: NOMAD.stoaRouter, amount: "0" })]);
    expect(op.moves).toEqual([]);
  });

  it("an agent mint pays its fee in NOMAD to the burn address and the treasury", () => {
    const { op } = byName("mint-plain");
    const mint = op.calls.find((c) => c.kind === "nomad-mint")!;
    expect(mint.target).toBe(NOMAD.agents);
    const fees = op.moves.filter((m) => m.token === NOMAD_TOKEN && m.from === op.sender).map((m) => m.to);
    expect(fees.sort()).toEqual(["0x000000000000000000000000000000000000dead", NOMAD.treasury].sort());
  });

  it("a bundle with two operations of the same account decodes both, each matched to its own event by nonce", () => {
    // Built from the real runner-buy transaction: a second operation of the same account, signed with the
    // owner key and carrying no call, is added to the bundle AHEAD of the real one, and its
    // UserOperationEvent follows the real one's. Matching by position would pair them wrongly.
    const { o } = byName("runner-buy");
    const real = decodeFunctionData({ abi: NOMAD_ABI.handleOps, data: o.tx.input as Hex }).args;
    const op1 = real[0].find((x) => x.sender.toLowerCase() === o.sender)!;
    const op2 = { ...op1, nonce: 7n, initCode: "0x" as Hex, callData: "0x" as Hex };
    const input = encodeFunctionData({ abi: NOMAD_ABI.handleOps, args: [[op2, op1], real[1]] });
    const ev1Index = o.receipt.logs.findIndex((l) => l.topics[0] === TOPICS.userOperation && l.topics[2] === topicOfAddress(o.sender));
    const ev1 = o.receipt.logs[ev1Index];
    const hash2 = `0x${"ab".repeat(32)}`;
    const ev2: RawLog = { ...ev1, topics: [TOPICS.userOperation, hash2, topicOfAddress(o.sender), topicOfAddress(NOMAD.paymaster)], data: encodeAbiParameters([{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [7n, true, 1n, 1n]) };
    const logs = [...o.receipt.logs.slice(0, ev1Index + 1), ev2, ...o.receipt.logs.slice(ev1Index + 1)];
    const ops = decodeSponsoredOps({ ...o.tx, input }, { ...o.receipt, logs }, o.sender);
    expect(ops).toHaveLength(2);
    const [a, b] = ops;
    expect(a.userOpHash).toBe(ev1.topics[1]);
    expect(a.signer).toBe("session-key");
    expect(opKind(a)).toBe("trade");
    expect(a.calls.find((c) => c.swap)!.swap!.consistent).toBe(true);
    // The added operation: its own hash, the owner key from its own nonce, no call and none of the swap's logs.
    expect(b).toMatchObject({ userOpHash: hash2, signer: "owner", calls: [], moves: [] });
    // The single-operation entry point still returns the first.
    expect(decodeSponsoredOp({ ...o.tx, input }, { ...o.receipt, logs }, o.sender)!.userOpHash).toBe(ev1.topics[1]);
  });

  it("an event whose nonce matches no operation of the account in the bundle is not decoded", () => {
    const { o } = byName("runner-buy");
    const logs = o.receipt.logs.map((l) =>
      l.topics[0] === TOPICS.userOperation && l.topics[2] === topicOfAddress(o.sender) ? { ...l, data: `0x${"0".repeat(63)}9${l.data.slice(66)}` } : l,
    );
    expect(decodeSponsoredOps(o.tx, { ...o.receipt, logs }, o.sender)).toEqual([]);
  });

  /**
   * Two Stoa swaps of the same pair (USDG → the same token) in ONE operation, built from the real
   * runner-buy transaction: its approve + swap calls are repeated with half the input, and its swap logs
   * (account → router payment, pool hops, router → account payout, router event) are repeated with the
   * second swap's own amounts. Summing over the operation would merge them; each must keep its own.
   */
  function twoSwaps(mut: { out2?: (out1: bigint, min2: bigint) => bigint; dropSecondRouterEvent?: boolean } = {}) {
    const { o } = byName("runner-buy");
    const acc = o.sender;
    const handle = decodeFunctionData({ abi: NOMAD_ABI.handleOps, data: o.tx.input as Hex }).args;
    const op = handle[0].find((x) => x.sender.toLowerCase() === acc)!;
    const d = decodeFunctionData({ abi: NOMAD_ABI.account, data: op.callData });
    const calls = d.functionName === "executeBatch" ? [...d.args[0]] : [{ target: d.args[0], value: d.args[1], data: d.args[2] }];
    const swapCall = calls.find((c) => c.data.startsWith("0x8ccfa2ca"))!;
    const p = decodeFunctionData({ abi: NOMAD_ABI.swap, data: swapCall.data }).args[0];
    const in2 = p.amountIn / 2n, min2 = p.minOut / 2n;
    const swap2 = encodeFunctionData({ abi: NOMAD_ABI.swap, functionName: "swap", args: [{ ...p, amountIn: in2, minOut: min2 }] });
    const callData = encodeFunctionData({ abi: NOMAD_ABI.account, functionName: "executeBatch", args: [[...calls, ...calls.map((c) => (c === swapCall ? { ...c, data: swap2 } : c))]] });
    const input = encodeFunctionData({ abi: NOMAD_ABI.handleOps, args: [handle[0].map((x) => (x === op ? { ...op, callData } : x)), handle[1]] });

    const L = o.receipt.logs;
    const before = L.findIndex((l) => l.topics[0] === TOPICS.beforeExecution);
    const evAt = L.findIndex((l) => l.topics[0] === TOPICS.userOperation && l.topics[2] === topicOfAddress(acc));
    const seg1 = L.slice(before + 1, evAt);
    const tokenIn = p.tokenIn.toLowerCase(), tokenOut = p.tokenOut.toLowerCase();
    const from = (l: RawLog) => `0x${l.topics[1].slice(26)}`, to = (l: RawLog) => `0x${l.topics[2].slice(26)}`;
    const isPay = (l: RawLog) => l.topics[0] === TOPICS.transfer && l.address.toLowerCase() === tokenIn && from(l) === acc && to(l) === NOMAD.stoaRouter;
    const isPayout = (l: RawLog) => l.topics[0] === TOPICS.transfer && l.address.toLowerCase() === tokenOut && from(l) === NOMAD.stoaRouter && to(l) === acc;
    const isRouterEvent = (l: RawLog) => l.address.toLowerCase() === NOMAD.stoaRouter && l.topics[0].startsWith(TOPICS.stoaSwap);
    expect(seg1.filter(isRouterEvent)).toHaveLength(1);
    const out1 = BigInt(seg1.find(isPayout)!.data);
    const out2 = mut.out2 ? mut.out2(out1, min2) : out1 / 2n;
    const word = (n: bigint) => n.toString(16).padStart(64, "0");
    const seg2 = seg1
      .map((l, k) => {
        let data = l.data;
        if (isPay(l)) data = `0x${word(in2)}`;
        else if (isPayout(l)) data = `0x${word(out2)}`;
        else if (isRouterEvent(l)) data = `0x${l.data.slice(2, 130)}${word(in2)}${word(out2)}${l.data.slice(258)}`;
        return { ...l, data, logIndex: `0x${(1000 + k).toString(16)}` };
      })
      .filter((l) => !(mut.dropSecondRouterEvent && isRouterEvent(l)));
    const logs = [...L.slice(0, before + 1), ...seg1, ...seg2, ...L.slice(evAt)];
    const decoded = decodeSponsoredOps({ ...o.tx, input }, { ...o.receipt, logs }, acc);
    expect(decoded).toHaveLength(1);
    return { op: decoded[0], in1: p.amountIn, in2, out1, out2, min2 };
  }

  it("two swaps of the same pair in one operation keep their own amounts and router events", () => {
    const { op, in1, in2, out1, out2 } = twoSwaps();
    const swaps = op.calls.filter((c) => c.swap).map((c) => c.swap!);
    expect(swaps).toHaveLength(2);
    expect(opKind(op)).toBe("trade");
    expect(swaps.map((s) => [s.paid, s.received, s.amountIn])).toEqual([
      [in1.toString(), out1.toString(), in1.toString()],
      [in2.toString(), out2.toString(), in2.toString()],
    ]);
    for (const s of swaps) expect(s).toMatchObject({ evidence: "own-logs", consistent: true, routerEventMatches: true });
    expect(swaps[0].routerEvent!.amountOut).toBe(out1.toString());
    expect(swaps[1].routerEvent!.amountOut).toBe(out2.toString());
    expect(swaps[0].routerEvent!.logIndex).not.toBe(swaps[1].routerEvent!.logIndex);
    // The operation's token movements still list every transfer.
    expect(op.moves.filter((m) => m.to === NOMAD.stoaRouter).map((m) => m.amount)).toEqual([in1.toString(), in2.toString()]);
  });

  it("only the swap whose own receipt falls short is inconsistent", () => {
    const { op, min2 } = twoSwaps({ out2: (_o, m) => m - 1n });
    const [a, b] = op.calls.filter((c) => c.swap).map((c) => c.swap!);
    expect(a.consistent).toBe(true);
    expect(b).toMatchObject({ consistent: false, received: (min2 - 1n).toString(), routerEventMatches: true });
  });

  it("swaps whose router events do not pair with the calls are unattributable, never merged", () => {
    const { op } = twoSwaps({ dropSecondRouterEvent: true });
    const swaps = op.calls.filter((c) => c.swap).map((c) => c.swap!);
    expect(swaps).toHaveLength(2);
    for (const s of swaps) expect(s).toMatchObject({ evidence: "unattributable", paid: null, received: null, consistent: false, routerEvent: null });
  });

  it("an owner withdrawal from an agent wallet sends every token to the owner's main account", () => {
    const { op } = byName("withdrawal");
    const to = new Set(op.calls.map((c) => c.to));
    expect(to.size).toBe(1);
    expect(op.calls.every((c) => c.kind === "transfer")).toBe(true);
  });
});

describe("Nomad events and the token ↔ wallet link", () => {
  const mints = fx.mintedLogs.map(decodeMinted);

  it("decodes all 14 Minted events, numbered 1 to 14", () => {
    expect(mints.map((m) => Number(m.tokenId))).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(mints[0]).toMatchObject({ tokenId: "1", name: "Zach", creator: "0xad44de6f62a0386edc53fb66ead6f4f61b7014ee" });
    expect(() => decodeMinted({ ...fx.mintedLogs[0], address: USDG })).toThrow();
  });

  it("reads an agent wallet's owner and set-up time from the account factory event", () => {
    const { o } = byName("install-trade");
    const l = o.receipt.logs.find((x) => x.topics[0] === TOPICS.accountDeployed)!;
    const a = decodeAccountDeployed(l);
    expect(a.address).toBe(o.sender);
    expect(a.role).toBe("agent");
    expect(a.createdAt).not.toBeNull();
    expect(() => decodeAccountDeployed({ ...l, address: USDG })).toThrow();
  });

  it("links a wallet to the mint that follows its set-up, and is only inferred", () => {
    const main = "0x145ddee0c5a581a960f818a59d9a45d5d6067a5f";
    const byMain = mints.filter((m) => m.creator === main);
    const created = (iso: string): NomadAccount => ({ address: "0xaaf97020e944db100b62d27db9be1eea1ea16298", owner: "0x3e23f6aa40fcd95adfae8497cf2eeaece93df318", salt: "1", role: "agent", createdAt: iso, deployTx: "0x", deployBlock: 0 });
    // Token #14 was minted at 2026-12-06T22:42:14Z (block 131,784,846).
    const time = (b: number) => (b === 131_784_846 ? Date.parse("2026-12-06T22:42:14Z") / 1000 : null);
    const linked = linkWalletToMint(created("2026-12-06T22:41:50.000Z"), byMain, time);
    expect(linked.mint?.tokenId).toBe("14");
    expect(linked).toMatchObject({ deltaSec: 24, confidence: "high" });
    // Set up after the mint, or long before it: no link.
    expect(linkWalletToMint(created("2026-12-06T22:43:00.000Z"), byMain, time).mint).toBeNull();
    expect(linkWalletToMint(created("2026-12-06T20:00:00.000Z"), byMain, time).mint).toBeNull();
    // A main account (salt 0) is never linked to a token as its wallet.
    expect(linkWalletToMint({ ...created("2026-12-06T22:41:50.000Z"), role: "main", createdAt: null }, byMain as NomadMint[], time).mint).toBeNull();
  });

  it("a token two of the owner's wallets would claim is linked to neither, from either side", () => {
    const main = "0x145ddee0c5a581a960f818a59d9a45d5d6067a5f";
    const byMain = mints.filter((m) => m.creator === main);
    const time = (b: number) => (b === 131_784_846 ? Date.parse("2026-12-06T22:42:14Z") / 1000 : null);
    const w = (address: string, iso: string): NomadAccount => ({ address, owner: "0x3e23f6aa40fcd95adfae8497cf2eeaece93df318", salt: "1", role: "agent", createdAt: iso, deployTx: "0x", deployBlock: 0 });
    const a = w("0x00000000000000000000000000000000000000a1", "2026-12-06T22:41:50.000Z");
    const b = w("0x00000000000000000000000000000000000000b2", "2026-12-06T22:42:00.000Z");
    const lone = linkOwnerWallets([a], byMain, time);
    expect(lone.byWallet.get(a.address)!.mint?.tokenId).toBe("14");
    const both = linkOwnerWallets([a, b], byMain, time);
    expect(both.claimants.get("14")!.map((x) => x.address)).toEqual([a.address, b.address]);
    for (const x of [a, b]) {
      const l = both.byWallet.get(x.address)!;
      expect(l.mint).toBeNull();
      expect(!l.mint && l.reason).toMatch(/2 agent wallets of this owner were set up just before token #14/);
    }
    // Main accounts never take part.
    expect(linkOwnerWallets([{ ...a, role: "main", createdAt: null }], byMain, time).byWallet.size).toBe(0);
  });
});
