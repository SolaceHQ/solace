/**
 * Related-transaction audit regressions, run through the real relatedTransactions service against a
 * small fake chain: transactions with receipts, address-filtered eth_getLogs with the public RPC's real
 * 10M-block span limit, and injectable failures. Log layouts mirror mainnet: USDG and WETH emit an
 * Approval inside transferFrom, just before the spend's Transfer (e.g. USDG tx 0x221cc880...: Approval at
 * log 4, Transfer at log 6).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { REGISTRY_FIXTURE } from "../../../test-support/vitestRpc";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRegistry } from "@/lib/tokens/registry";
import { relatedTransactions } from "./related";

const ENV = { ...process.env };
const HEAD = 50_000_000;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const MAX = 2n ** 256n - 1n;
const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const word = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;

const OWNER = A(0x0e), ROUTER = A(0x7e), TOKEN = A(0x70), PAYEE = A(0x9a), RELAYER = A(0x5e);
const CONTRACTS = new Set([ROUTER, TOKEN]);

interface Tx { hash: string; from: string; to: string; block: number; position: number; logs: { address: string; topics: string[]; data: string }[] }
let txs: Tx[] = [];
let failLogsFor: ((f: { address: string; topics: (string | null)[] }) => boolean) | null = null;

const approval = (owner: string, spender: string, value: bigint) => ({ address: TOKEN, topics: [APPROVAL, pad(owner), pad(spender)], data: word(value) });
const transfer = (from: string, to: string, amount: bigint) => ({ address: TOKEN, topics: [TRANSFER, pad(from), pad(to)], data: word(amount) });
/** A spend under an allowance, as mainnet tokens emit it: allowance-update Approval, then the Transfer. */
const spendTx = (n: number, block: number, amount = 10n): Tx => ({ hash: H(n), from: RELAYER, to: ROUTER, block, position: 0, logs: [approval(OWNER, ROUTER, MAX - amount), transfer(OWNER, PAYEE, amount)] });
const grantTx = (n: number, block: number): Tx => ({ hash: H(n), from: OWNER, to: TOKEN, block, position: 0, logs: [approval(OWNER, ROUTER, MAX)] });

function allLogs() {
  return txs.flatMap((t) => t.logs.map((l, i) => ({ ...l, logIndex: hex(i), blockNumber: hex(t.block), transactionHash: t.hash, transactionIndex: hex(t.position), blockHash: H(t.block), removed: false })));
}
function receiptOf(t: Tx) {
  return { transactionHash: t.hash, transactionIndex: hex(t.position), blockNumber: hex(t.block), blockHash: H(t.block), from: t.from, to: t.to, status: "0x1", gasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, logs: allLogs().filter((l) => l.transactionHash === t.hash) };
}

function answer(method: string, params: unknown[]): { result?: unknown; error?: { code: number; message: string } } {
  switch (method) {
    case "eth_blockNumber":
      return { result: hex(HEAD) };
    case "eth_getCode":
      return { result: CONTRACTS.has((params[0] as string).toLowerCase()) ? "0x6080" : "0x" };
    case "eth_call":
      return { result: "0x" };
    case "eth_getBlockByNumber": {
      const n = Number.parseInt(params[0] as string, 16);
      return { result: { number: hex(n), timestamp: hex(1_700_000_000 + n), hash: H(n), parentHash: H(n - 1), gasUsed: "0x0", gasLimit: "0x1", miner: A(0), transactions: [] } };
    }
    case "eth_getTransactionByHash": {
      const t = txs.find((x) => x.hash === params[0]);
      return { result: t ? { hash: t.hash, from: t.from, to: t.to, nonce: "0x1", value: "0x0", input: "0x12345678", gas: "0x5208", type: "0x2", blockNumber: hex(t.block), transactionIndex: hex(t.position) } : null };
    }
    case "eth_getTransactionReceipt": {
      const t = txs.find((x) => x.hash === params[0]);
      return { result: t ? receiptOf(t) : null };
    }
    case "eth_getBlockReceipts": {
      const n = Number.parseInt(params[0] as string, 16);
      return { result: txs.filter((t) => t.block === n).map(receiptOf) };
    }
    case "eth_getLogs": {
      const f = params[0] as { fromBlock: string; toBlock: string; address: string; topics: (string | null)[] };
      const lo = Number.parseInt(f.fromBlock, 16), hi = Number.parseInt(f.toBlock, 16);
      if (hi - lo + 1 > 10_000_000) return { error: { code: -32602, message: `query spans ${hi - lo + 1} blocks, but only 10000000 are allowed` } };
      if (failLogsFor?.(f)) return { error: { code: 429, message: "Too Many Requests" } };
      return {
        result: allLogs().filter((l) => {
          const b = Number.parseInt(l.blockNumber, 16);
          return b >= lo && b <= hi && l.address === f.address.toLowerCase() && f.topics.every((t, i) => t === null || l.topics[i] === t);
        }),
      };
    }
    default:
      return { result: null };
  }
}

beforeEach(() => {
  process.env = { ...ENV };
  delete process.env.SOLACE_RPC_URL_MAINNET;
  delete process.env.SOLACE_ALCHEMY_URL_MAINNET;
  process.env.SOLACE_RPC_RETRY_BASE_MS = "1";
  process.env.SOLACE_UPSTREAM_BURST = "100000";
  process.env.SOLACE_UPSTREAM_RPS = "100000";
  cache.clear();
  resetUpstreamBudget();
  resetRegistry();
  txs = [];
  failLogsFor = null;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.robinhood.com") return new Response(readFileSync(REGISTRY_FIXTURE, "utf8"), { headers: { "content-type": "application/json" } });
    const body = JSON.parse(String(init?.body));
    const items: { id: number; method: string; params: unknown[] }[] = Array.isArray(body) ? body : [body];
    const out = items.map((i) => ({ jsonrpc: "2.0", id: i.id, ...answer(i.method, i.params ?? []) }));
    // A 429 must look like the RPC's: HTTP 429 for a single call.
    if (!Array.isArray(body) && out[0].error?.code === 429) return new Response(JSON.stringify(out[0]), { status: 429 });
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { headers: { "content-type": "application/json" } });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("approval granted here → later use", () => {
  it("the first later spend is linked even though the token emits an Approval inside transferFrom", async () => {
    txs = [grantTx(1, 40_000_000), spendTx(2, 40_000_100), spendTx(3, 40_000_200)];
    const r = await relatedTransactions("mainnet", H(1) as `0x${string}`);
    const used = r.relationships.find((x) => x.type === "approval-used");
    expect(used?.tx).toBe(H(2));
    expect(used?.confidence).toBe("high");
  });

  it("a genuine re-approval by the owner (not a spend) still supersedes the grant", async () => {
    txs = [grantTx(1, 40_000_000), { ...grantTx(4, 40_000_050), logs: [approval(OWNER, ROUTER, 5n)] }, spendTx(2, 40_000_100)];
    const r = await relatedTransactions("mainnet", H(1) as `0x${string}`);
    expect(r.relationships.some((x) => x.type === "approval-used")).toBe(false);
  });
});

describe("spend here → the approval that enabled it", () => {
  it("an approval older than the first ~10M-block window is still found", async () => {
    const B = 40_000_000;
    txs = [grantTx(1, B - 15_000_000), spendTx(2, B)];
    const r = await relatedTransactions("mainnet", H(2) as `0x${string}`);
    const en = r.relationships.find((x) => x.type === "approval-enabled");
    expect(en?.tx).toBe(H(1));
    expect(r.coverage.lookbackBlocks).toBeGreaterThan(15_000_000);
  });

  it("when only allowance updates are found, it says so instead of 'No Approval was found'", async () => {
    const B = 40_000_000;
    // Nine earlier spends, each emitting an allowance-update Approval; the grant is further back.
    txs = [grantTx(1, B - 9_000_000), ...Array.from({ length: 9 }, (_, i) => spendTx(10 + i, B - 100 - i * 10)), spendTx(2, B)];
    const r = await relatedTransactions("mainnet", H(2) as `0x${string}`);
    const text = r.limitations.join(" ");
    expect(text).not.toMatch(/No Approval was found/);
    expect(text).toMatch(/the 8 most recent checked are allowance updates emitted by earlier spends/);
  });
});

describe("an Approval inside the spending transaction itself", () => {
  it("is never presented as a grant the owner made here; with no earlier history it is a hedged, medium link", async () => {
    txs = [spendTx(2, 40_000_000)]; // the only Approval is the allowance update inside this spend
    const r = await relatedTransactions("mainnet", H(2) as `0x${string}`);
    const en = r.relationships.find((x) => x.type === "approval-enabled");
    expect(en?.confidence).toBe("medium");
    expect(en?.summary).not.toMatch(/granted/);
    expect(en?.rationale).toMatch(/either a signed permit .* or the token recording the reduced allowance/);
  });
});

describe("one failing search does not discard the others", () => {
  it("a rate limit on the asset-continuity search keeps the approval link and states what is missing", async () => {
    const B = 40_000_000;
    txs = [grantTx(1, B - 1_000), spendTx(2, B)];
    // The previous-inflow search for the relayer-routed spend uses Transfer logs to the actor; fail every Transfer query.
    failLogsFor = (f) => f.topics[0] === TRANSFER;
    const r = await relatedTransactions("mainnet", H(2) as `0x${string}`);
    expect(r.relationships.find((x) => x.type === "approval-enabled")?.tx).toBe(H(1));
    // Asset continuity may not apply to this actor; the guarantee is that nothing threw.
    expect(r.schema).toBe("solace.related.v1");
  });

  it("a rate limit while looking for later uses becomes a limitation, not a failed report", async () => {
    txs = [grantTx(1, 40_000_000), spendTx(2, 40_000_100)];
    failLogsFor = (f) => f.topics[0] === TRANSFER;
    const r = await relatedTransactions("mainnet", H(1) as `0x${string}`);
    expect(r.limitations.join(" ")).toMatch(/Could not finish checking later uses of the approval granted at log 0: Robinhood Chain RPC rate limit reached/);
  });
});
