/**
 * JSON-RPC cassettes: record real Robinhood Chain responses once, replay them
 * deterministically in tests. Used by Vitest service/API tests (fetch stub) and
 * by the Playwright mock RPC server.
 *
 * Determinism: the chain head is pinned per network. eth_blockNumber returns the
 * pinned head and "latest" block tags are rewritten to it, both when recording and
 * when replaying, so every derived request (head - n, scan windows) is identical.
 * State reads tagged "latest" (balances, code, eth_call) keep their tag.
 */
import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";

export type NetworkKey = "mainnet" | "testnet" | "alchemy-mainnet";

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const aggregate3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

export interface CassetteEntry {
  result?: unknown;
  error?: { code: number; message: string };
}

export interface Cassette {
  description: string;
  recordedAt: string;
  pinnedHead: Partial<Record<NetworkKey, number>>;
  entries: Record<string, CassetteEntry>;
}

interface RpcReq {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown[];
}

const BLOCK_TAG_METHODS = new Set(["eth_getBlockByNumber", "eth_getBlockReceipts"]);

export function pinParams(method: string, params: unknown[], head: number | undefined): unknown[] {
  if (head === undefined || !BLOCK_TAG_METHODS.has(method)) return params;
  return params.map((p, i) => (i === 0 && p === "latest" ? `0x${head.toString(16)}` : p));
}

export function cassetteKey(network: NetworkKey, method: string, params: unknown[]): string {
  return `${network} ${method} ${JSON.stringify(params)}`;
}

export function emptyCassette(description: string): Cassette {
  return { description, recordedAt: new Date().toISOString(), pinnedHead: {}, entries: {} };
}

export interface ServeOptions {
  cassette: Cassette;
  network: NetworkKey;
  mode: "replay" | "record";
  /** Upstream sender for record mode: posts a JSON-RPC body and returns the parsed JSON. */
  upstream?: (body: unknown) => Promise<unknown>;
  onMiss?: (key: string) => void;
}

function isAggregate3(req: RpcReq): boolean {
  if (req.method !== "eth_call") return false;
  const p = req.params?.[0] as { to?: unknown; data?: unknown } | undefined;
  return typeof p?.to === "string" && p.to.toLowerCase() === MULTICALL3 && typeof p.data === "string" && p.data.startsWith("0x82ad56cb");
}

/**
 * Multicall3 aggregate3 runs the same view calls at the same block as issuing them one by one, so
 * it is served from (and in record mode recorded into) the cassette as those individual eth_calls.
 * Cassettes stay call-by-call, and a sub-call missing from the cassette is a miss like any other.
 */
async function serveAggregate3(req: RpcReq, o: ServeOptions): Promise<unknown> {
  const [call, tag] = req.params as [{ to: string; data: `0x${string}` }, unknown];
  const { args } = decodeFunctionData({ abi: aggregate3Abi, data: call.data });
  const subs: RpcReq[] = args[0].map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: "eth_call", params: [{ to: c.target.toLowerCase(), data: c.callData }, tag] }));
  const res = await serveRpc(subs, o);
  if (!Array.isArray(res)) return { jsonrpc: "2.0", id: req.id, error: (res as { error?: unknown })?.error ?? { code: -32603, message: "sub-call failed" } };
  const results = subs.map((s) => {
    const r = (res as { id: number | string; result?: unknown; error?: unknown }[]).find((x) => x && x.id === s.id);
    const ok = !!r && !r.error && typeof r.result === "string";
    return { success: ok, returnData: (ok ? r!.result : "0x") as `0x${string}` };
  });
  return { jsonrpc: "2.0", id: req.id, result: encodeFunctionResult({ abi: aggregate3Abi, functionName: "aggregate3", result: results }) };
}

/** Serve one JSON-RPC request body (single or batch) from / into a cassette. */
export async function serveRpc(body: RpcReq | RpcReq[], o: ServeOptions): Promise<unknown> {
  const list = Array.isArray(body) ? body : [body];
  const out: unknown[] = [];
  const toFetch: { req: RpcReq; key: string; params: unknown[] }[] = [];

  if (o.mode === "record" && o.cassette.pinnedHead[o.network] === undefined && o.upstream) {
    const r = (await o.upstream({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] })) as { result?: string };
    // Pin slightly behind the tip: load-balanced nodes may lag.
    if (r.result) o.cassette.pinnedHead[o.network] = Number.parseInt(r.result, 16) - 100;
  }
  const head = o.cassette.pinnedHead[o.network];

  for (const req of list) {
    if (isAggregate3(req)) {
      out.push(await serveAggregate3(req, o));
      continue;
    }
    if (req.method === "eth_blockNumber" && head !== undefined) {
      out.push({ jsonrpc: "2.0", id: req.id, result: `0x${head.toString(16)}` });
      continue;
    }
    const params = pinParams(req.method, req.params ?? [], head);
    const key = cassetteKey(o.network, req.method, params);
    const hit = o.cassette.entries[key];
    if (hit) {
      out.push({ jsonrpc: "2.0", id: req.id, ...hit });
    } else if (o.mode === "record") {
      toFetch.push({ req, key, params });
      out.push(null);
    } else {
      o.onMiss?.(key);
      out.push({ jsonrpc: "2.0", id: req.id, error: { code: -32099, message: `cassette miss: ${key.slice(0, 160)}` } });
    }
  }

  if (toFetch.length && o.upstream) {
    const upstreamBody = toFetch.map((t, i) => ({ jsonrpc: "2.0", id: i + 1, method: t.req.method, params: t.params }));
    const res = (await o.upstream(upstreamBody)) as { id: number; result?: unknown; error?: { code: number; message: string } }[];
    // A non-array reply (e.g. a 429 without ids) or any missing id: pass the upstream error
    // through untouched so the client's retry logic runs, and record nothing.
    if (!Array.isArray(res) || toFetch.some((_, i) => !res.some((r) => r.id === i + 1))) {
      return Array.isArray(res) ? { jsonrpc: "2.0", error: { code: 429, message: "Too Many Requests" } } : res;
    }
    const byId = new Map(res.map((r) => [r.id, r]));
    toFetch.forEach((t, i) => {
      const r = byId.get(i + 1);
      const entry: CassetteEntry = r?.error ? { error: r.error } : { result: r?.result ?? null };
      // Never persist transient rate-limit errors.
      if (!(r?.error && r.error.code === 429)) o.cassette.entries[t.key] = entry;
      const idx = out.indexOf(null);
      out[idx] = { jsonrpc: "2.0", id: t.req.id, ...entry };
    });
  }
  return Array.isArray(body) ? out : out[0];
}
