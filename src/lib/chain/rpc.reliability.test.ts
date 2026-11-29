/**
 * Live-read reliability: bounded retry of transient RPC failures, disclosed fallback,
 * and honest failure when every source is down. Uses an in-memory fake chain behind a
 * stubbed fetch so each failure class (connection reset, 5xx, timeout, malformed body,
 * wrong chain) can be injected precisely.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { isDataSourceError } from "./errors";
import { classifyFetchFailure } from "./rpc";
import { networkStatus } from "@/lib/services/network";
import { blockReport } from "@/lib/services/block";
import { GET as networkRoute } from "@/app/api/v1/network/route";

const ENV = { ...process.env };
const PRIMARY = "rpc.mainnet.chain.robinhood.com";
const FALLBACK = "fallback.example";
const HEAD = 1_000_000;

type Mode = "ok" | "reset" | "http503" | "timeout" | "malformed" | "wrong-chain";
interface Host {
  mode: Mode;
  /** Fail this many requests with `mode`, then answer normally. Infinity = keep failing. */
  failFor: number;
  requests: number;
  methods: string[];
}
let hosts: Record<string, Host>;

const hex = (n: number) => `0x${n.toString(16)}`;
const block = (n: number) => ({
  number: hex(n),
  hash: `0x${n.toString(16).padStart(64, "0")}`,
  parentHash: `0x${(n - 1).toString(16).padStart(64, "0")}`,
  timestamp: hex(1_700_000_000 + n),
  gasUsed: "0x5208",
  gasLimit: "0x1c9c380",
  miner: "0x" + "00".repeat(20),
  transactions: [],
});

function answer(host: Host, req: { id: number; method: string; params: unknown[] }) {
  host.methods.push(req.method);
  const chainId = host.mode === "wrong-chain" ? "0x1" : "0x1237"; // 4663, Robinhood Chain mainnet
  const result = (() => {
    switch (req.method) {
      case "eth_chainId":
        return chainId;
      case "eth_gasPrice":
        return "0x989680";
      case "eth_blockNumber":
        return hex(HEAD);
      case "eth_getBlockByNumber": {
        const tag = req.params[0] as string;
        const n = tag === "latest" ? HEAD : Number.parseInt(tag, 16);
        return n > HEAD ? null : block(n);
      }
      case "eth_getBlockReceipts":
        return [];
      default:
        return null;
    }
  })();
  return { jsonrpc: "2.0", id: req.id, result };
}

beforeEach(() => {
  process.env.SOLACE_RPC_RETRY_BASE_MS = "1";
  delete process.env.SOLACE_RPC_URL_MAINNET;
  delete process.env.SOLACE_RPC_FALLBACK_URL_MAINNET;
  cache.clear();
  resetUpstreamBudget();
  resetRateLimits();
  hosts = {
    [PRIMARY]: { mode: "ok", failFor: 0, requests: 0, methods: [] },
    [FALLBACK]: { mode: "ok", failFor: 0, requests: 0, methods: [] },
  };
  vi.stubGlobal("fetch", vi.fn(serve));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** The fake chain: answers JSON-RPC per host, or fails as that host's mode says. */
async function serve(url: string, init: RequestInit): Promise<Response> {
  const host = hosts[new URL(url).host];
  if (!host) throw new Error(`Unexpected network access in test: ${url}`);
  host.requests++;
  const failing = host.mode !== "ok" && host.mode !== "wrong-chain" && host.requests <= host.failFor;
  if (failing && host.mode === "reset") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  if (failing && host.mode === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  if (failing && host.mode === "http503") return new Response("<html>bad gateway</html>", { status: 503 });
  if (failing && host.mode === "malformed") return new Response('[{"jsonrpc":"2.0","id"', { status: 200 });
  const body = JSON.parse(String(init.body));
  const out = Array.isArray(body) ? body.map((b) => answer(host, b)) : answer(host, body);
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const enableFallback = () => (process.env.SOLACE_RPC_FALLBACK_URL_MAINNET = `https://${FALLBACK}/rpc`);
const fail = (h: string, mode: Mode, failFor = Infinity) => Object.assign(hosts[h], { mode, failFor });
async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a failure");
}

describe("failure classification", () => {
  it("separates network failures from timeouts and keeps only a short cause code", () => {
    expect(classifyFetchFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }))).toEqual({ kind: "network", cause: "ECONNRESET" });
    expect(classifyFetchFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } })).kind).toBe("timeout");
    expect(classifyFetchFailure(new DOMException("x", "TimeoutError")).kind).toBe("timeout");
    // Upstream text (which can carry URLs) never becomes the cause.
    expect(classifyFetchFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "https://secret.example/key" } })).cause).toBe("TypeError");
  });
});

describe("primary-source failure followed by recovery", () => {
  it.each<[Mode, string]>([
    ["reset", "dropped connection"],
    ["http503", "HTTP 5xx"],
    ["malformed", "truncated body"],
  ])("a single %s (%s) is retried and the primary still serves the data", async (mode) => {
    fail(PRIMARY, mode, 1);
    const s = await networkStatus("mainnet");
    expect(s.sourceRole).toBe("primary");
    expect(s.fallbackReason).toBeNull();
    expect(s.rpcHost).toBe(PRIMARY);
    expect(s.head).toBe(HEAD);
    expect(hosts[FALLBACK].requests).toBe(0);
  });

  it("retries are bounded: a persistent failure stops after 3 attempts, never loops", async () => {
    fail(PRIMARY, "reset");
    const e = await errorOf(networkStatus("mainnet"));
    expect(isDataSourceError(e) && e.code).toBe("UPSTREAM_ERROR");
    expect(hosts[PRIMARY].requests).toBe(3);
  });

  it("timeouts are not retried (the client would give up before a retry could answer)", async () => {
    fail(PRIMARY, "timeout");
    const e = await errorOf(networkStatus("mainnet"));
    expect(isDataSourceError(e) && e.code).toBe("TIMEOUT");
    expect(hosts[PRIMARY].requests).toBe(1);
  });

  it("after an outage served by the fallback, the next refresh goes back to the primary", async () => {
    enableFallback();
    fail(PRIMARY, "reset");
    const during = await networkStatus("mainnet");
    expect(during.sourceRole).toBe("fallback");
    fail(PRIMARY, "ok", 0);
    cache.clear(); // the 3 s status cache expires before the next poll
    const after = await networkStatus("mainnet");
    expect(after).toMatchObject({ sourceRole: "primary", fallbackReason: null, rpcHost: PRIMARY });
  });
});

describe("fallback-source use and disclosure", () => {
  it("network status served by the fallback names it, and why the primary was not used", async () => {
    enableFallback();
    fail(PRIMARY, "timeout");
    const s = await networkStatus("mainnet");
    expect(s).toMatchObject({ sourceRole: "fallback", fallbackReason: "TIMEOUT", rpcHost: FALLBACK, chainIdVerified: true, head: HEAD });
  });

  it("a block report comes entirely from one source, and fallback data is never relabelled as primary", async () => {
    enableFallback();
    fail(PRIMARY, "http503");
    const viaFallback = await blockReport("mainnet", HEAD - 5);
    expect(viaFallback.source).toMatchObject({ role: "fallback", rpcHost: FALLBACK, fallbackReason: "UPSTREAM_ERROR" });
    expect(hosts[FALLBACK].methods).toEqual(expect.arrayContaining(["eth_blockNumber", "eth_getBlockByNumber", "eth_getBlockReceipts"]));

    fail(PRIMARY, "ok", 0);
    hosts[PRIMARY].methods = [];
    const viaPrimary = await blockReport("mainnet", HEAD - 5);
    expect(viaPrimary.source).toMatchObject({ role: "primary", rpcHost: PRIMARY, fallbackReason: null });
    // The immutable block cached from the fallback was not reused under the primary's name.
    expect(hosts[PRIMARY].methods).toContain("eth_getBlockByNumber");
  });

  it("a fallback on a different chain is refused before any of its data is used", async () => {
    enableFallback();
    fail(PRIMARY, "reset");
    hosts[FALLBACK].mode = "wrong-chain";
    const e = await errorOf(networkStatus("mainnet"));
    expect(isDataSourceError(e) && e.code).toBe("UPSTREAM_ERROR");
    expect((e as Error).message).toMatch(/fallback RPC also failed/);
    expect(hosts[FALLBACK].methods).toEqual(["eth_chainId"]);
  });

  it("non-transient answers (block not produced yet) do not trigger the fallback", async () => {
    enableFallback();
    const e = await errorOf(blockReport("mainnet", HEAD + 10));
    expect(isDataSourceError(e) && e.code).toBe("NOT_FOUND");
    expect(hosts[FALLBACK].requests).toBe(0);
  });

  it("a fallback-served request stays within the route's per-request upstream cap", async () => {
    enableFallback();
    // Primary answers the first batch, then drops: the most expensive case (both sources do full work).
    hosts[PRIMARY].mode = "reset";
    hosts[PRIMARY].failFor = Infinity;
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (new URL(url).host === PRIMARY && first) {
          first = false;
          hosts[PRIMARY].mode = "ok";
          const r = await serve(url, init);
          hosts[PRIMARY].mode = "reset";
          return r;
        }
        return serve(url, init);
      }),
    );
    const res = await networkRoute(new Request("http://localhost/api/v1/network?network=mainnet"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ sourceRole: "fallback", rpcHost: FALLBACK });
    expect(Number(res.headers.get("x-solace-upstream-calls"))).toBeLessThanOrEqual(60);
  });
});

describe("unavailable when all sources fail", () => {
  it("the API returns a typed error, not the last good data, once the cached status has expired", async () => {
    enableFallback();
    const ok = await networkRoute(new Request("http://localhost/api/v1/network?network=mainnet"));
    expect(ok.status).toBe(200);
    cache.clear(); // status cache expired
    fail(PRIMARY, "reset");
    fail(FALLBACK, "http503");
    const res = await networkRoute(new Request("http://localhost/api/v1/network?network=mainnet"));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ error: { code: "UPSTREAM_ERROR", message: "Could not reach Robinhood Chain RPC. The configured fallback RPC also failed." } });
    expect(JSON.stringify(body)).not.toMatch(/head|recentBlocks|fallback\.example/);
  });

  it("without a configured fallback, the primary's error is surfaced unchanged", async () => {
    fail(PRIMARY, "http503");
    const e = await errorOf(blockReport("mainnet", "latest"));
    expect(isDataSourceError(e) && e.message).toBe("Robinhood Chain RPC responded with HTTP 503.");
    expect(hosts[FALLBACK].requests).toBe(0);
  });
});
