/**
 * Wallet investigation audit regressions. A fake upstream stands in for the public RPC (with the
 * real eth_getLogs limit errors), Alchemy, the explorer API and the official token registry, so
 * each data-accuracy and reliability edge can be reproduced exactly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from "viem";
import { REGISTRY_FIXTURE } from "../../../test-support/vitestRpc";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { resetRegistry } from "@/lib/tokens/registry";
import { resetAlchemyState } from "@/lib/chain/providers/alchemy";
import { walletHistory } from "./history";
import { GET as walletGET } from "@/app/api/v1/address/[address]/route";
import { GET as historyGET } from "@/app/api/v1/address/[address]/history/route";
import { GET as explorerGET } from "@/app/api/v1/address/[address]/explorer/route";
import { GET as networkGET } from "@/app/api/v1/network/route";

const ENV = { ...process.env };
const HEAD = 125_000_000;
const WALLET = "0x1111111111111111111111111111111111111111";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const addr = (i: number, prefix = "a") => `0x${prefix.repeat(2)}${i.toString(16).padStart(38, "0")}`;

interface Log { address: string; topics: string[]; data: string; logIndex: string; blockNumber: string; transactionHash: string }
let logs: Log[] = [];
/** eth_getLogs fails with the RPC's real "too many results" error for ranges wider than this. */
let maxResultSpan = Infinity;
let alchemyPages: unknown[] = [];
let explorerBody: { status: number; type: string; body: string } = { status: 200, type: "application/json", body: '{"items":[]}' };
let calls: string[] = [];

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const aggregate3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);
/** Fake token contracts addr(i, "b"): name "Token i", symbol "TKi", 18 decimals. Token 7 reverts on symbol(). */
let multicallBroken = false;
function tokenCall(to: string, data: string): { ok: boolean; data: string } {
  const m = /^0xbb0*([0-9a-f]+)$/.exec(to.toLowerCase());
  if (!m) return { ok: true, data: "0x" };
  const i = Number.parseInt(m[1], 16);
  const sel = data.slice(0, 10);
  if (sel === "0x06fdde03") return { ok: true, data: encodeAbiParameters([{ type: "string" }], [`Token ${i}`]) };
  if (sel === "0x95d89b41") return i === 7 ? { ok: false, data: "0x" } : { ok: true, data: encodeAbiParameters([{ type: "string" }], [`TK${i}`]) };
  if (sel === "0x313ce567") return { ok: true, data: encodeAbiParameters([{ type: "uint8" }], [18]) };
  return { ok: false, data: "0x" };
}

function rpcResult(method: string, params: unknown[]): { result?: unknown; error?: { code: number; message: string } } {
  switch (method) {
    case "eth_blockNumber":
      return { result: hex(HEAD) };
    case "eth_chainId":
      return { result: "0x1237" };
    case "eth_gasPrice":
      return { result: "0x989680" };
    case "eth_getBalance":
      return { result: "0xde0b6b3a7640000" };
    case "eth_getTransactionCount":
      return { result: "0x5" };
    case "eth_getCode":
      return { result: "0x" };
    case "eth_call": {
      const { to, data } = params[0] as { to: string; data: string };
      if (to.toLowerCase() === MULTICALL3) {
        if (multicallBroken) return { error: { code: 3, message: "execution reverted" } };
        const { args } = decodeFunctionData({ abi: aggregate3Abi, data: data as `0x${string}` });
        const results = args[0].map((c) => {
          const r = tokenCall(c.target, c.callData);
          return { success: r.ok, returnData: r.data as `0x${string}` };
        });
        return { result: encodeFunctionResult({ abi: aggregate3Abi, functionName: "aggregate3", result: results }) };
      }
      const r = tokenCall(to, data);
      return r.ok ? { result: r.data } : { error: { code: 3, message: "execution reverted" } };
    }
    case "eth_getBlockByNumber": {
      const n = params[0] === "latest" ? HEAD : Number.parseInt(params[0] as string, 16);
      return { result: { number: hex(n), timestamp: hex(1_700_000_000 + Math.floor(n / 8)), transactions: [], gasUsed: "0x0", gasLimit: "0x1", hash: pad(hex(n)), parentHash: pad(hex(n - 1)), miner: addr(0) } };
    }
    case "eth_getLogs": {
      const f = params[0] as { fromBlock: string; toBlock: string; topics: (string | null)[] };
      const lo = Number.parseInt(f.fromBlock, 16);
      const hi = Number.parseInt(f.toBlock, 16);
      if (hi - lo + 1 > 30_000) return { error: { code: -32602, message: `query spans ${hi - lo + 1} blocks (${lo} to ${hi}), but only 30000 are allowed for this request` } };
      if (hi - lo + 1 > maxResultSpan) return { error: { code: -32000, message: "logs matched by query exceeds limit of 10000" } };
      const [, fromT, toT] = f.topics;
      const out = logs.filter((l) => {
        const b = Number.parseInt(l.blockNumber, 16);
        return b >= lo && b <= hi && (!fromT || l.topics[1] === fromT) && (!toT || l.topics[2] === toT);
      });
      return { result: out };
    }
    default:
      return { result: null };
  }
}

beforeEach(() => {
  process.env = { ...ENV };
  delete process.env.SOLACE_RPC_URL_MAINNET;
  delete process.env.SOLACE_RPC_FALLBACK_URL_MAINNET;
  delete process.env.SOLACE_CLIENT_IP_HEADER;
  process.env.SOLACE_RPC_RETRY_BASE_MS = "1";
  process.env.SOLACE_RATE_CAPACITY = "100000";
  process.env.SOLACE_UPSTREAM_BURST = "100000";
  process.env.SOLACE_UPSTREAM_RPS = "100000";
  cache.clear();
  resetUpstreamBudget();
  resetRateLimits();
  resetRegistry();
  resetAlchemyState();
  logs = [];
  maxResultSpan = Infinity;
  multicallBroken = false;
  alchemyPages = [];
  explorerBody = { status: 200, type: "application/json", body: '{"items":[]}' };
  calls = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.robinhood.com") return new Response(readFileSync(REGISTRY_FIXTURE, "utf8"), { headers: { "content-type": "application/json" } });
    if (url.host === "robinhoodchain.blockscout.com") return new Response(explorerBody.body, { status: explorerBody.status, headers: { "content-type": explorerBody.type } });
    const body = JSON.parse(String(init?.body));
    if (url.host === "robinhood-mainnet.g.alchemy.com") {
      calls.push(body.method);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: alchemyPages.shift() ?? { transfers: [] } }));
    }
    if (url.host !== "rpc.mainnet.chain.robinhood.com") throw new Error(`Unexpected network access: ${url.host}`);
    const items: { id: number; method: string; params: unknown[] }[] = Array.isArray(body) ? body : [body];
    calls.push(...items.map((i) => i.method));
    const out = items.map((i) => ({ jsonrpc: "2.0", id: i.id, ...rpcResult(i.method, i.params) }));
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { headers: { "content-type": "application/json" } });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** n inbound ERC-20 transfers from n distinct counterparties, spread over the newest blocks, cycling through `tokens` token contracts. */
function inbound(n: number, tokens: number, newest = HEAD - 100) {
  for (let i = 0; i < n; i++) {
    logs.push({
      address: addr(i % tokens, "b"),
      topics: [TRANSFER, pad(addr(i + 1)), pad(WALLET)],
      data: pad(hex(1_000 + i)),
      logIndex: hex(i % 50),
      blockNumber: hex(newest - i * 37),
      transactionHash: pad(hex(0xabc000 + i)),
    });
  }
}

const networkStatusReq = () => networkGET(new Request("http://localhost/api/v1/network?network=mainnet"));
const count = (method: string) => calls.filter((c) => c === method).length;
const wallet = (qs: string) => walletGET(new Request(`http://localhost/api/v1/address/${WALLET}?network=mainnet&${qs}`), { params: Promise.resolve({ address: WALLET }) } as never);
const history = (qs = "direction=in") => historyGET(new Request(`http://localhost/api/v1/address/${WALLET}/history?network=mainnet&${qs}`), { params: Promise.resolve({ address: WALLET }) } as never);
const explorer = () => explorerGET(new Request(`http://localhost/api/v1/address/${WALLET}/explorer?network=mainnet`), { params: Promise.resolve({ address: WALLET }) } as never);

const alchemyTransfer = (i: number, over: Record<string, unknown> = {}) => ({
  uniqueId: `${pad(hex(0xfeed00 + i))}:log:${i}`,
  hash: pad(hex(0xfeed00 + i)),
  blockNum: hex(HEAD - 10 - i),
  from: addr(i + 1),
  to: WALLET,
  category: "erc20",
  rawContract: { value: hex(5_000 + i), address: addr(i, "c"), decimal: "0x12" },
  metadata: { blockTimestamp: "2026-11-29T00:00:00.000Z" },
  ...over,
});

describe("wallet scan: counts and limits are reported truthfully", () => {
  it("reports the true counterparty total when more than 100 exist, and says the list is limited", async () => {
    inbound(150, 3);
    const res = await wallet("windows=1");
    expect(res.status).toBe(200);
    const r = await res.json();
    expect(r.counterparties).toHaveLength(100);
    expect(r.totals.counterparties).toBe(150);
    expect(r.limitations.join(" ")).toMatch(/100 most active of 150 counterparties/);
  });

  it("an empty before= parameter means 'latest', not block 0", async () => {
    const r = await (await wallet("windows=1&before=")).json();
    expect(r.scan.toBlock).toBe(HEAD - 64);
    expect(r.scan.fromBlock).toBe(HEAD - 64 - 30_000 + 1);
  });

  it("a busy wallet whose windows need range splitting, with many tokens, completes within the request cap", async () => {
    inbound(200, 40);
    maxResultSpan = 3_750; // every window splits three levels deep before the RPC accepts it
    const res = await wallet("windows=4");
    const body = await res.json();
    expect(res.status, JSON.stringify(body.error ?? {})).toBe(200);
    expect(body.totals.transfers).toBe(200);
  });

  it("too many transfers even after splitting: the message fits the current window count", async () => {
    inbound(5, 1);
    maxResultSpan = 100; // never accepted
    const one = await (await wallet("windows=1")).json();
    expect(one.error.code).toBe("RANGE_TOO_LARGE");
    expect(one.error.message).not.toMatch(/Reduce windows to 1/);
    expect(one.error.message).toMatch(/Full history/);
    cache.clear();
    const three = await (await wallet("windows=3")).json();
    expect(three.error.message).toMatch(/fewer windows/);
  });
});

describe("full history (Alchemy): accuracy and limits", () => {
  beforeEach(() => {
    process.env.SOLACE_ALCHEMY_URL_MAINNET = "https://robinhood-mainnet.g.alchemy.com/v2";
  });

  it("a page with many distinct tokens loads (token metadata fits the request cap)", async () => {
    alchemyPages = [{ transfers: Array.from({ length: 30 }, (_, i) => alchemyTransfer(i)) }];
    const res = await history();
    const body = await res.json();
    expect(res.status, JSON.stringify(body.error ?? {})).toBe(200);
    expect(body.available).toBe(true);
    expect(body.records).toHaveLength(30);
  });

  it("an ERC-1155 batch transfer keeps every token id and amount", async () => {
    alchemyPages = [
      {
        transfers: [
          alchemyTransfer(1, {
            category: "erc1155",
            rawContract: { value: null, address: addr(9, "c"), decimal: null },
            erc1155Metadata: [
              { tokenId: "0x1", value: "0x5" },
              { tokenId: "0x2", value: "0x7" },
            ],
          }),
        ],
      },
    ];
    const h = await walletHistory("mainnet", WALLET as `0x${string}`, "in", null);
    expect(h.available).toBe(true);
    if (!h.available) return;
    expect(h.records.map((r) => [r.tokenId, r.amount])).toEqual([
      ["1", "5"],
      ["2", "7"],
    ]);
    expect(new Set(h.records.map((r) => r.uniqueId)).size).toBe(2);
  });

  it.each(["erc20", "external", "internal"])("a %s transfer without an amount is rejected, never shown as 0", async (category) => {
    alchemyPages = [{ transfers: [alchemyTransfer(1, { category, rawContract: { value: null, address: category === "erc20" ? addr(1, "c") : null, decimal: null } })] }];
    const h = await walletHistory("mainnet", WALLET as `0x${string}`, "in", null);
    expect(h).toMatchObject({ available: false, reason: "malformed-response" });
  });
});

describe("explorer fallback: malformed upstream data is reported, not a server error", () => {
  it.each([
    ["truncated JSON", '{"items":[{"hash":"0x'],
    ["an item without a hash", '{"items":[{"block_number":5,"value":"1"}]}'],
    ["items that is not a list", '{"items":"nope"}'],
  ])("%s", async (_name, body) => {
    explorerBody = { status: 200, type: "application/json", body };
    const res = await explorer();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: false, reason: expect.stringMatching(/unexpected|malformed/i) });
  });

  it("a valid page still parses", async () => {
    explorerBody = { status: 200, type: "application/json", body: JSON.stringify({ items: [{ hash: pad("0x1"), block_number: 5, value: "10", status: "ok", from: { hash: WALLET }, to: null }], next_page_params: null }) };
    expect(await (await explorer()).json()).toMatchObject({ available: true, items: [{ value: "10", status: "success", to: null }] });
  });
});

describe("scan efficiency: fewer upstream calls, same data", () => {
  it("a heavy scan reads token metadata in one multicall and fits within one client's bucket", async () => {
    inbound(200, 40);
    const res = await wallet("windows=1");
    const r = await res.json();
    expect(res.status).toBe(200);
    expect(r.tokens[addr(3, "b")]).toMatchObject({ name: "Token 3", symbol: "TK3", decimals: 18 });
    const metaCalls = calls.filter((c) => c === "eth_call").length;
    expect(metaCalls).toBeLessThanOrEqual(2); // was 3 per token: 120
    expect(Number(res.headers.get("x-solace-upstream-calls"))).toBeLessThanOrEqual(120); // was ~226
  });

  it("if the multicall itself fails, metadata is read call by call with the same result", async () => {
    inbound(20, 10);
    multicallBroken = true;
    const r = await (await wallet("windows=1")).json();
    expect(r.tokens[addr(3, "b")]).toMatchObject({ name: "Token 3", symbol: "TK3", decimals: 18 });
    expect(count("eth_call")).toBe(1 + 10 * 3);
  });

  it("a failing call inside the multicall leaves only that field unknown", async () => {
    inbound(20, 10);
    const r = await (await wallet("windows=1")).json();
    expect(r.tokens[addr(7, "b")]).toMatchObject({ name: "Token 7", symbol: null, decimals: 18 });
    expect(r.tokens[addr(6, "b")]).toMatchObject({ symbol: "TK6" });
  });

  it("identical concurrent scans share one upstream fetch, and a repeat within seconds is served from cache", async () => {
    inbound(60, 5);
    const [a, b] = await Promise.all([wallet("windows=1"), wallet("windows=1")]);
    const single = calls.length;
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.headers.get("x-solace-upstream-calls"), b.headers.get("x-solace-upstream-calls")]).toContain("0");
    expect((await a.json()).totals).toEqual((await b.json()).totals);
    const again = await wallet("windows=1");
    expect(again.headers.get("x-solace-upstream-calls")).toBe("0");
    expect(calls.length).toBe(single);
  });
});

describe("shared limits: one investigation cannot block other users", () => {
  beforeEach(() => {
    // The real limiter defaults (120 tokens, 2/s) with every visitor in one bucket (no client-IP header).
    delete process.env.SOLACE_RATE_CAPACITY;
  });

  it("a heavy wallet scan does not rate-limit the live views of everyone sharing the bucket", async () => {
    inbound(200, 40);
    maxResultSpan = 3_750; // the worst case: every window splits
    const heavy = await wallet("windows=4");
    expect(heavy.status).toBe(200);
    const live = await networkStatusReq();
    expect(live.status).toBe(200);
  });

  it("a rate-limited response says how long to wait", async () => {
    process.env.SOLACE_RATE_CAPACITY = "3";
    inbound(5, 1);
    let res: Response | null = null;
    for (let i = 0; i < 5 && (!res || res.status !== 429); i++) res = await wallet(`windows=1&before=${HEAD - 200_000 - i}`);
    expect(res!.status).toBe(429);
    const body = await res!.json();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.message).toMatch(/Try again in \d+ seconds?\./);
    expect(Number(res!.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
