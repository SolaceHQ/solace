import "server-only";
import { z } from "zod";
import type { NetworkId } from "@/config/chains";
import { alchemyConfig, type AlchemyConfig } from "@/config/providers.server";
import { cache, TTL } from "@/lib/server/cache";
import { chargeRequest } from "@/lib/server/requestContext";
import { Semaphore, sleep } from "@/lib/server/concurrency";
import { sanitizeForLog } from "@/lib/chain/rpc";
import type { Hex } from "@/lib/reconstruct/types";
import { ALCHEMY_CU, CuBudget } from "./budget";
import type { ArchiveStateSource, FallbackReason, ProviderResult, TransferHistorySource, TransferPage, TransferRecord } from "./types";

/**
 * Alchemy adapter (free tier). Used only for capabilities the public RPC lacks:
 * transfer history (including internal ETH) and archive state. Every call:
 *  - reserves compute units first (never sent when a cap would be exceeded),
 *  - counts against the API request's upstream cap,
 *  - is validated; malformed responses are rejected, never passed through,
 *  - falls back with an explicit reason on any failure.
 * A circuit breaker pauses the provider after repeated failures.
 */
const TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60_000;

class ProviderError extends Error {
  constructor(readonly reason: FallbackReason, message: string) {
    super(message);
  }
}

const lc = (s: string) => s.toLowerCase() as Hex;
const hexStr = z.string().regex(/^0x[0-9a-fA-F]*$/);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const transferSchema = z.object({
  uniqueId: z.string().min(1).max(200),
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  blockNum: hexStr,
  from: address,
  to: address.nullable(),
  category: z.enum(["external", "internal", "erc20", "erc721", "erc1155"]),
  erc721TokenId: hexStr.nullable().optional(),
  erc1155Metadata: z.array(z.object({ tokenId: hexStr, value: hexStr })).nullable().optional(),
  tokenId: hexStr.nullable().optional(),
  rawContract: z.object({ value: hexStr.nullable(), address: address.nullable(), decimal: hexStr.nullable().optional() }),
  metadata: z.object({ blockTimestamp: z.string() }).nullable().optional(),
});
const transfersResultSchema = z.object({ transfers: z.array(z.unknown()).max(1000), pageKey: z.string().max(500).optional() });

/**
 * One provider transfer to one or more records, or null when it fails validation.
 * - ERC-1155 batch transfers carry several {tokenId, value} pairs: each becomes its own record
 *   (uniqueId suffixed #<index>), so no token id or amount is dropped.
 * - A value transfer (ETH, internal ETH, ERC-20) without an amount is malformed: it is rejected,
 *   never shown as 0.
 */
/** Hex quantity to a decimal string; null for an empty quantity ("0x"), which is not a number. */
const int = (h: string): string | null => (/^0x[0-9a-fA-F]+$/.test(h) ? BigInt(h).toString() : null);

function normalize(raw: unknown): TransferRecord[] | null {
  const r = transferSchema.safeParse(raw);
  if (!r.success) return null;
  const t = r.data;
  const ts = t.metadata?.blockTimestamp ? Math.floor(Date.parse(t.metadata.blockTimestamp) / 1000) : null;
  const base = {
    hash: lc(t.hash),
    blockNumber: Number.parseInt(t.blockNum, 16),
    timestamp: ts !== null && Number.isFinite(ts) ? ts : null,
    category: t.category,
    from: lc(t.from),
    to: t.to ? lc(t.to) : null,
    token: t.category === "external" || t.category === "internal" ? null : t.rawContract.address ? lc(t.rawContract.address) : null,
    traceAddress: t.category === "internal" ? (t.uniqueId.split(":internal:")[1] ?? null) : null,
  };
  if (t.category === "erc1155") {
    const items = (t.erc1155Metadata ?? []).map((m) => ({ amount: int(m.value), tokenId: int(m.tokenId) }));
    if (!items.length || items.some((m) => m.amount === null || m.tokenId === null)) return null;
    return items.map((m, i) => ({ ...base, uniqueId: items.length > 1 ? `${t.uniqueId}#${i}` : t.uniqueId, amount: m.amount!, tokenId: m.tokenId! }));
  }
  if (t.category === "erc721") {
    const id = t.erc721TokenId ?? t.tokenId ?? null;
    const tokenId = id === null ? null : int(id);
    if (id !== null && tokenId === null) return null;
    return [{ ...base, uniqueId: t.uniqueId, amount: "1", tokenId }];
  }
  const amount = t.rawContract.value === null ? null : int(t.rawContract.value);
  if (amount === null) return null;
  return [{ ...base, uniqueId: t.uniqueId, amount, tokenId: null }];
}

interface State {
  budget: CuBudget;
  sem: Semaphore;
  failures: number;
  openUntil: number;
}
const g = globalThis as unknown as { __solaceAlchemy?: Map<string, State> };
const states = (g.__solaceAlchemy ??= new Map());

function stateFor(network: NetworkId, cfg: AlchemyConfig): State {
  let s = states.get(network);
  if (!s) {
    s = { budget: new CuBudget(cfg.dailyCu, cfg.monthlyCu), sem: new Semaphore(4), failures: 0, openUntil: 0 };
    states.set(network, s);
  }
  return s;
}

export function alchemyStatus(network: NetworkId) {
  const cfg = alchemyConfig(network);
  if (!cfg) return { configured: false as const };
  const s = stateFor(network, cfg);
  return { configured: true as const, circuitOpen: Date.now() < s.openUntil, budget: s.budget.snapshot() };
}

/** Test hook. */
export function resetAlchemyState() {
  states.clear();
}

let id = 1;
type RpcBody = { result?: unknown; error?: { code?: number; message?: string } };

async function rpc<T>(network: NetworkId, cfg: AlchemyConfig, method: string, params: unknown[]): Promise<T> {
  const s = stateFor(network, cfg);
  if (Date.now() < s.openUntil) throw new ProviderError("circuit-open", "Alchemy is paused after repeated failures.");
  const cu = ALCHEMY_CU[method] ?? 26;
  if (!s.budget.reserve(cu)) throw new ProviderError("budget-exhausted", "Alchemy compute-unit budget for this period is used up.");
  chargeRequest(1);
  for (let attempt = 1; ; attempt++) {
    await s.sem.acquire();
    let res: Response;
    try {
      res = await fetch(cfg.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "solace/0.1", ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch {
      s.sem.release();
      fail(s);
      throw new ProviderError("unavailable", "Alchemy could not be reached.");
    }
    s.sem.release();
    let body: RpcBody | null = null;
    try {
      body = (await res.json()) as RpcBody;
    } catch {
      body = null;
    }
    if (res.status === 429 || body?.error?.code === 429) {
      if (attempt < MAX_ATTEMPTS) {
        await sleep(500 * attempt);
        continue;
      }
      fail(s);
      throw new ProviderError("rate-limited", "Alchemy rate limit reached.");
    }
    if (res.status === 401 || res.status === 403) {
      fail(s);
      throw new ProviderError("unavailable", `Alchemy rejected the request (HTTP ${res.status}); check the API key.`);
    }
    if (!res.ok || !body || typeof body !== "object") {
      fail(s);
      throw new ProviderError(res.ok ? "malformed-response" : "unavailable", `Alchemy responded with HTTP ${res.status}.`);
    }
    if (body.error) {
      console.warn(`[alchemy] ${method}: ${sanitizeForLog(String(body.error.message ?? ""))}`);
      fail(s);
      throw new ProviderError("unavailable", `Alchemy rejected ${method}.`);
    }
    if (!("result" in body)) {
      fail(s);
      throw new ProviderError("malformed-response", `Alchemy returned no result for ${method}.`);
    }
    s.failures = 0;
    return body.result as T;
  }
}

function fail(s: State) {
  s.failures++;
  if (s.failures >= BREAKER_THRESHOLD) {
    s.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
    s.failures = 0;
  }
}

async function guarded<T>(fn: () => Promise<T>): Promise<ProviderResult<T>> {
  try {
    return { ok: true, data: await fn(), source: "alchemy" };
  } catch (e) {
    if (e instanceof ProviderError) return { ok: false, reason: e.reason, detail: e.message };
    // Request-level caps (REQUEST_TOO_EXPENSIVE) must still abort the request.
    throw e;
  }
}

/** Strict: one record that fails validation rejects the page, so partial data is never passed on. */
function parseTransfers(result: unknown): TransferPage {
  const r = transfersResultSchema.safeParse(result);
  if (!r.success) throw new ProviderError("malformed-response", "Alchemy transfer response did not match the expected shape.");
  const records = r.data.transfers.map(normalize);
  if (records.some((x) => x === null)) throw new ProviderError("malformed-response", "An Alchemy transfer record failed validation.");
  return { records: (records as TransferRecord[][]).flat(), nextCursor: r.data.pageKey ?? null };
}

export function alchemyTransferHistory(network: NetworkId, head: number): TransferHistorySource | null {
  const cfg = alchemyConfig(network);
  if (!cfg) return null;
  return {
    transfersFor: (addr, direction, cursor, pageSize) =>
      guarded(() =>
        cache.wrap(`alc:hist:${network}:${addr}:${direction}:${cursor ?? ""}:${pageSize}`, 60_000, async () =>
          parseTransfers(
            await rpc(network, cfg, "alchemy_getAssetTransfers", [
              {
                fromBlock: "0x0",
                toBlock: "latest",
                [direction === "out" ? "fromAddress" : "toAddress"]: addr,
                category: ["external", "internal", "erc20", "erc721", "erc1155"],
                order: "desc",
                withMetadata: true,
                excludeZeroValue: false,
                maxCount: `0x${Math.min(Math.max(pageSize, 1), 1000).toString(16)}`,
                ...(cursor ? { pageKey: cursor } : {}),
              },
            ]),
          ),
        ),
      ),
    internalTransfersInBlock: (block) =>
      guarded(() =>
        // Blocks well behind the head are immutable: cache them permanently.
        cache.wrap(`alc:int:${network}:${block}`, block < head - 64 ? TTL.immutable : 15_000, async () => {
          const all: TransferRecord[] = [];
          let pageKey: string | null = null;
          for (let i = 0; i < 3; i++) {
            const page = parseTransfers(
              await rpc(network, cfg, "alchemy_getAssetTransfers", [
                { fromBlock: `0x${block.toString(16)}`, toBlock: `0x${block.toString(16)}`, category: ["internal"], maxCount: "0x3e8", withMetadata: false, ...(pageKey ? { pageKey } : {}) },
              ]),
            );
            all.push(...page.records.filter((r) => r.category === "internal"));
            pageKey = page.nextCursor;
            if (!pageKey) break;
          }
          if (pageKey) throw new ProviderError("unavailable", "Block has more internal transfers than Solace reads per request.");
          return all;
        }),
      ),
  };
}

export function alchemyArchiveState(network: NetworkId): ArchiveStateSource | null {
  const cfg = alchemyConfig(network);
  if (!cfg) return null;
  return {
    call: (to, data, block) =>
      guarded(() =>
        cache.wrap(`alc:call:${network}:${to}:${data}:${block}`, TTL.immutable, async () => {
          const r = await rpc<unknown>(network, cfg, "eth_call", [{ to, data }, `0x${block.toString(16)}`]);
          if (typeof r !== "string" || !/^0x[0-9a-fA-F]*$/.test(r)) throw new ProviderError("malformed-response", "Alchemy eth_call result was not hex.");
          return r as Hex;
        }),
      ),
    balance: (addr, block) =>
      guarded(() =>
        cache.wrap(`alc:bal:${network}:${addr}:${block}`, TTL.immutable, async () => {
          const r = await rpc<unknown>(network, cfg, "eth_getBalance", [addr, `0x${block.toString(16)}`]);
          if (typeof r !== "string" || !/^0x[0-9a-fA-F]+$/.test(r)) throw new ProviderError("malformed-response", "Alchemy eth_getBalance result was not hex.");
          return BigInt(r).toString();
        }),
      ),
  };
}
