import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bucketKey, chargeExtra, clientKeyFrom, resetRateLimits, takeToken } from "./rateLimit";
import { handle } from "./api";
import { cache, TtlCache } from "./cache";
import { resetUpstreamBudget } from "./upstreamBudget";
import { buildDocumentCsp, cspOptionsFromEnv, API_CSP } from "./csp";
import { rpc, rpcBatch, sanitizeForLog } from "@/lib/chain/rpc";
import { classifyCode } from "@/lib/chain/reads";
import { resolveNetwork, withNetwork } from "@/lib/networkResolve";
import { GET as txGET } from "@/app/api/v1/tx/[hash]/route";
import { GET as addrGET } from "@/app/api/v1/address/[address]/route";
import { GET as resolveGET } from "@/app/api/v1/tokens/resolve/route";
import { GET as tokenGET } from "@/app/api/v1/token/[address]/route";
import { GET as finalityGET } from "@/app/api/v1/finality/[block]/route";

const ENV = { ...process.env };
const req = (url: string, headers: Record<string, string> = {}) => new Request(`http://localhost${url}`, { headers });

/** Fake RPC: every call returns a fixed result; counts calls. */
function fakeRpc(reply: (m: { method: string }) => object = () => ({ result: "0x1237" })) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const list = Array.isArray(body) ? body : [body];
    list.forEach((b) => calls.push(b.method));
    const res = list.map((b) => ({ jsonrpc: "2.0", id: b.id, ...reply(b) }));
    return new Response(JSON.stringify(Array.isArray(body) ? res : res[0]), { headers: { "content-type": "application/json" } });
  });
  return calls;
}

beforeEach(() => {
  resetRateLimits();
  resetUpstreamBudget();
  cache.clear();
});
afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("C1: client identity cannot be spoofed", () => {
  it("ignores forwarding headers unless the operator configures one", () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    expect(clientKeyFrom(req("/", { "x-forwarded-for": "10.0.0.1" }))).toBe("shared");
    expect(clientKeyFrom(req("/", { "x-forwarded-for": "10.0.0.2" }))).toBe("shared");
  });
  it("with x-forwarded-for, uses the entry appended by the trusted proxy, not client-prepended ones", () => {
    process.env.SOLACE_CLIENT_IP_HEADER = "x-forwarded-for";
    process.env.SOLACE_TRUSTED_PROXY_HOPS = "1";
    const k = (v: string) => clientKeyFrom(req("/", { "x-forwarded-for": v }));
    expect(k("6.6.6.6, 203.0.113.9")).toBe(k("203.0.113.9"));
    expect(k("7.7.7.7, 203.0.113.9")).toBe(k("203.0.113.9"));
    expect(k("6.6.6.6, 203.0.113.9")).not.toBe(k("6.6.6.6"));
    process.env.SOLACE_TRUSTED_PROXY_HOPS = "2";
    expect(k("6.6.6.6, 198.51.100.4, 10.0.0.1")).toBe(k("198.51.100.4, 10.0.0.1"));
  });
  it("rejects malformed values", () => {
    process.env.SOLACE_CLIENT_IP_HEADER = "x-real-ip";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(clientKeyFrom(req("/", { "x-real-ip": "not-an-ip; drop" }))).toBe("shared");
    expect(clientKeyFrom(req("/", { "x-real-ip": "2001:db8::1" }))).toMatch(/^ip:[0-9a-f]{32}$/);
  });
});

describe("rate-limit debt is bounded", () => {
  it("one very expensive request cannot lock a client out for more than about a minute", () => {
    delete process.env.SOLACE_RATE_CAPACITY;
    delete process.env.SOLACE_RATE_REFILL;
    expect(takeToken("c1", 1).ok).toBe(true);
    chargeExtra("c1", 10_000); // far beyond any route cap
    const r = takeToken("c1", 1);
    expect(r.ok).toBe(false);
    expect(r.retryAfter).toBeLessThanOrEqual(Math.ceil((120 + 1) / 2)); // at most one bucket of debt
    expect(takeToken("c2", 1).ok).toBe(true); // other clients unaffected
  });
});

describe("client identity on Vercel without explicit configuration", () => {
  const v = (ip?: string) => req("/", ip ? { "x-vercel-forwarded-for": ip } : {});
  it("running on Vercel (VERCEL=1) uses x-vercel-forwarded-for automatically", () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    process.env.VERCEL = "1";
    const a = clientKeyFrom(v("203.0.113.7"));
    const b = clientKeyFrom(v("198.51.100.23"));
    expect(a).not.toBe("shared");
    expect(a).not.toBe(b);
  });
  it("not on Vercel, the same header is ignored (it could be client-supplied)", () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    delete process.env.VERCEL;
    expect(clientKeyFrom(v("203.0.113.7"))).toBe("shared");
  });
  it("SOLACE_CLIENT_IP_HEADER=none forces the shared bucket even on Vercel", () => {
    process.env.VERCEL = "1";
    process.env.SOLACE_CLIENT_IP_HEADER = "none";
    expect(clientKeyFrom(v("203.0.113.7"))).toBe("shared");
  });
  it("on Vercel with the header missing, requests fall back to the shared bucket", () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    process.env.VERCEL = "1";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(clientKeyFrom(v())).toBe("shared");
  });
});

describe("Vercel client IP (SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for)", () => {
  const vercel = (value?: string) => req("/", value === undefined ? {} : { "x-vercel-forwarded-for": value });
  beforeEach(() => {
    process.env.SOLACE_CLIENT_IP_HEADER = "x-vercel-forwarded-for";
  });

  it("a valid value gives each client its own bucket", () => {
    process.env.SOLACE_RATE_CAPACITY = "5";
    const a = clientKeyFrom(vercel("203.0.113.7"));
    const b = clientKeyFrom(vercel("198.51.100.23"));
    const v6 = clientKeyFrom(vercel("2001:db8::42"));
    expect(new Set([a, b, v6, "shared"]).size).toBe(4);
    expect(clientKeyFrom(vercel("203.0.113.7"))).toBe(a); // stable for the same client
    expect(clientKeyFrom(vercel("2001:DB8::42"))).toBe(v6); // case-insensitive IPv6
    for (let i = 0; i < 5; i++) expect(takeToken(a).ok).toBe(true);
    expect(takeToken(a).ok).toBe(false); // a is exhausted...
    expect(takeToken(b).ok).toBe(true); // ...b is unaffected
    expect(takeToken("shared").ok).toBe(true);
  });

  it("end to end: one client exhausting its bucket does not rate-limit another", async () => {
    process.env.SOLACE_RATE_CAPACITY = "3";
    const call = (ip: string) => txGET(req("/api/v1/tx/0xdead", { "x-vercel-forwarded-for": ip }), { params: Promise.resolve({ hash: "0xdead" }) });
    const first: number[] = [];
    for (let i = 0; i < 6; i++) first.push((await call("203.0.113.7")).status);
    expect(first).toContain(429);
    expect((await call("198.51.100.23")).status).toBe(400); // invalid hash, but not rate limited
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace", "   "],
    ["not an IP", "unknown"],
    ["injection attempt", "203.0.113.7; drop"],
    ["a list (which entry would be trustworthy is undefined)", "6.6.6.6, 203.0.113.7"],
    ["IPv4 with port", "203.0.113.7:443"],
    ["out-of-range octet", "999.0.113.7"],
    ["bracketed IPv6", "[2001:db8::1]"],
    ["oversized", "1".repeat(500)],
  ])("%s value falls back to the shared bucket", (_name, value) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(clientKeyFrom(vercel(value))).toBe("shared");
  });

  it("the header name is server configuration only: nothing in the request can choose it", () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    const sneaky = new Request("http://localhost/api/v1/network?SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for&header=x-vercel-forwarded-for", {
      headers: { "x-vercel-forwarded-for": "203.0.113.7", "solace-client-ip-header": "x-vercel-forwarded-for", "x-client-ip-header": "x-vercel-forwarded-for" },
    });
    expect(clientKeyFrom(sneaky)).toBe("shared");
    // With the server configured for Vercel, a different client-supplied header is ignored.
    process.env.SOLACE_CLIENT_IP_HEADER = "x-vercel-forwarded-for";
    expect(clientKeyFrom(req("/", { "x-real-ip": "203.0.113.7" }))).toBe("shared");
  });

  it("no raw client IP appears in bucket keys, logs, response bodies or headers", async () => {
    const ip = "203.0.113.77";
    const logs: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    }
    expect(clientKeyFrom(vercel(ip))).not.toContain(ip);
    process.env.SOLACE_RATE_CAPACITY = "2";
    // Upstream failure (logs [rpc] and [api] lines), validation error, and rate limit.
    vi.stubGlobal("fetch", async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    });
    process.env.SOLACE_RPC_RETRY_BASE_MS = "1";
    const responses = [
      await handle(vercel(ip), { cost: 1, maxUpstreamCalls: 5 }, (n) => rpc(n, "eth_chainId")),
      await txGET(req("/api/v1/tx/0xdead", { "x-vercel-forwarded-for": ip }), { params: Promise.resolve({ hash: "0xdead" }) }),
      await txGET(req("/api/v1/tx/0xdead", { "x-vercel-forwarded-for": ip }), { params: Promise.resolve({ hash: "0xdead" }) }),
    ];
    expect(responses.map((r) => r.status)).toContain(429);
    // Malformed value warnings must not echo the value either.
    clientKeyFrom(vercel(`${ip}, 6.6.6.6`));
    clientKeyFrom(req("/", {}));
    for (const r of responses) {
      expect(await r.text()).not.toContain(ip);
      expect(JSON.stringify([...r.headers])).not.toContain(ip);
    }
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(ip);
    expect(logs.join("\n")).not.toContain("6.6.6.6");
  });
  it("rotating spoofed headers no longer bypasses the limit (end to end through the route)", async () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    const codes: number[] = [];
    for (let i = 0; i < 50; i++) {
      const res = await txGET(req("/api/v1/tx/0xdead", { "x-forwarded-for": `10.0.0.${i}` }), { params: Promise.resolve({ hash: "0xdead" }) });
      codes.push(res.status);
    }
    expect(codes).toContain(429); // previously all 400
  });
});

describe("C2: upstream amplification guards", () => {
  it("caps upstream calls per request", async () => {
    fakeRpc();
    const res = await handle(req("/api/x"), { cost: 1, maxUpstreamCalls: 3 }, async (n) => {
      for (let i = 0; i < 5; i++) await rpc(n, "eth_chainId");
      return {};
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("REQUEST_TOO_EXPENSIVE");
  });
  it("post-charges clients for the upstream calls they caused", async () => {
    process.env.SOLACE_RATE_CAPACITY = "50";
    fakeRpc();
    const res = await handle(req("/api/x"), { cost: 1, maxUpstreamCalls: 100 }, async (n) => {
      await rpcBatch(n, Array.from({ length: 60 }, () => ({ method: "eth_chainId", params: [] })));
      return {};
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-solace-upstream-calls")).toBe("60");
    expect(takeToken(bucketKey("shared", "investigation"), 1).ok).toBe(false); // in debt after 60 calls against capacity 50
    expect(takeToken(bucketKey("shared", "live"), 1).ok).toBe(true); // the live lane is a separate bucket
  });
  it("global upstream budget fails fast with UPSTREAM_BUSY instead of queueing", async () => {
    process.env.SOLACE_UPSTREAM_BURST = "5";
    process.env.SOLACE_UPSTREAM_RPS = "1";
    process.env.SOLACE_UPSTREAM_MAX_WAIT_MS = "50";
    fakeRpc();
    const res = await handle(req("/api/x"), { cost: 1, maxUpstreamCalls: 100 }, async (n) => {
      await rpcBatch(n, Array.from({ length: 5 }, () => ({ method: "eth_chainId", params: [] })), 5);
      await rpcBatch(n, Array.from({ length: 5 }, () => ({ method: "eth_chainId", params: [] })), 5);
      return {};
    });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("UPSTREAM_BUSY");
  });
  it("invalid wallet parameters are rejected cheaply with 400, not 500", async () => {
    const res = await addrGET(req("/api/v1/address/0xbce4db078e159fb0a75bd5c69421e17486aa68bb?windows=99"), {
      params: Promise.resolve({ address: "0xbce4db078e159fb0a75bd5c69421e17486aa68bb" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("token API validation", () => {
  it("rejects empty and oversized symbol queries", async () => {
    expect((await resolveGET(req("/api/v1/tokens/resolve?q="))).status).toBe(400);
    expect((await resolveGET(req(`/api/v1/tokens/resolve?q=${"x".repeat(65)}`))).status).toBe(400);
  });
  it("rejects malformed token addresses", async () => {
    const res = await tokenGET(req("/api/v1/token/0x123"), { params: Promise.resolve({ address: "0x123" }) });
    expect(res.status).toBe(400);
  });
});

describe("finality API", () => {
  it("rejects non-numeric blocks", async () => {
    const res = await finalityGET(req("/api/v1/finality/latest"), { params: Promise.resolve({ block: "latest" }) });
    expect(res.status).toBe(400);
  });
  it("contract reverts are a distinct, quiet error code (NodeInterface 'no batch yet')", async () => {
    fakeRpc(() => ({ error: { code: 3, message: "execution reverted" } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = await rpcBatch("mainnet", [{ method: "eth_call", params: [] }]);
    expect(items[0]).toEqual({ ok: false, error: "EXECUTION_REVERTED" });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("M3: upstream error text never reaches clients", () => {
  it("maps RPC errors to fixed messages and sanitises logs", async () => {
    const secret = "https://provider.example/v2/sk_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    fakeRpc(() => ({ error: { code: -32000, message: `internal failure at ${secret}` } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await handle(req("/api/x"), { cost: 1, maxUpstreamCalls: 5 }, (n) => rpc(n, "eth_getTransactionByHash", ["0x0"]));
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toContain("provider.example");
    expect(text).not.toContain("sk_live");
    expect(text).toContain("The RPC rejected eth_getTransactionByHash.");
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("sk_live");
    expect(logged).not.toContain("provider.example");
  });
  it("sanitizeForLog strips URLs and long tokens", () => {
    expect(sanitizeForLog("x https://a.b/c?k=1 y " + "A".repeat(40))).toBe("x [url] y [redacted]");
  });
});

describe("M5: cache is bounded by bytes", () => {
  it("evicts least recently used entries to stay under the byte budget", () => {
    const c = new TtlCache(100, 10_000, 8_000);
    c.set("a", "x".repeat(2000), 60_000); // ~4,000 bytes
    c.set("b", "x".repeat(2000), 60_000);
    c.get("a"); // a is now most recent
    c.set("c", "x".repeat(2000), 60_000);
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBeDefined();
    expect(c.size.bytes).toBeLessThanOrEqual(10_000);
  });
  it("does not cache single oversized values", () => {
    const c = new TtlCache(100, 10_000, 1_000);
    c.set("big", "x".repeat(1000), 60_000);
    expect(c.get("big")).toBeUndefined();
  });
});

describe("M1: EIP-7702 delegated accounts are not contracts", () => {
  it("classifies by bytecode", () => {
    expect(classifyCode("0x")).toBe("eoa");
    expect(classifyCode("0xef0100" + "ab".repeat(20))).toBe("delegated");
    expect(classifyCode("0x6080604052")).toBe("contract");
  });
});

describe("H5: network resolution is deterministic", () => {
  it("entity permalinks without a parameter mean mainnet, regardless of preference", () => {
    expect(resolveNetwork("/tx/0xabc", null, "testnet")).toBe("mainnet");
    expect(resolveNetwork("/tx/0xabc", "testnet", "mainnet")).toBe("testnet");
    expect(resolveNetwork("/", null, "testnet")).toBe("testnet");
    expect(resolveNetwork("/", "bogus", "mainnet")).toBe("mainnet");
  });
  it("generated links always carry the network", () => {
    expect(withNetwork("/tx/0x1", "mainnet")).toBe("/tx/0x1?network=mainnet");
    expect(withNetwork("/blocks?x=1", "testnet")).toBe("/blocks?x=1&network=testnet");
  });
});

describe("M7: text contrast meets WCAG AA", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const token = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))![1];
  const lum = (h: string) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  it.each(["text", "text-2", "text-3", "accent-text"])("--%s is >= 4.5:1 on every background surface", (fg) => {
    for (const bg of ["bg", "surface", "surface-2"]) expect(ratio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });
  it.each([["warn", "warn-soft"], ["danger", "danger-soft"], ["accent-text", "accent-soft"], ["info", "info-soft"]])("%s on %s is >= 4.5:1", (fg, bg) => {
    expect(ratio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("M4: content security policy", () => {
  it("allows scripts only via nonce in production", () => {
    const p = buildDocumentCsp("abc123");
    const script = p.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toContain("'nonce-abc123'");
    expect(script).not.toContain("unsafe-inline");
    expect(script).not.toContain("unsafe-eval");
    expect(p).toContain("frame-ancestors 'none'");
    expect(p).toContain("object-src 'none'");
    expect(p).toContain("connect-src 'self'");
  });
  it("production frames nothing and talks only to its own origin, even if a toolbar would be injected", () => {
    const prod = buildDocumentCsp("n", cspOptionsFromEnv({ NODE_ENV: "production", VERCEL_ENV: "production" }));
    expect(prod).toContain("frame-src 'none'");
    expect(prod).not.toContain("vercel.live");
    expect(prod).not.toContain("pusher");
    const local = buildDocumentCsp("n", cspOptionsFromEnv({ NODE_ENV: "production" }));
    expect(local).toBe(prod);
  });
  it("Vercel preview deployments allow exactly the Vercel Toolbar's documented sources", () => {
    const p = buildDocumentCsp("abc123", cspOptionsFromEnv({ NODE_ENV: "production", VERCEL_ENV: "preview" }));
    const d = Object.fromEntries(p.split("; ").map((x) => [x.split(" ")[0], x]));
    expect(d["frame-src"]).toBe("frame-src https://vercel.live");
    expect(d["connect-src"]).toBe("connect-src 'self' https://vercel.live wss://ws-us3.pusher.com");
    expect(d["img-src"]).toBe("img-src 'self' data: blob: https://vercel.live https://vercel.com");
    expect(d["font-src"]).toBe("font-src 'self' https://vercel.live https://assets.vercel.com");
    expect(d["style-src"]).toBe("style-src 'self' 'unsafe-inline' https://vercel.live");
    // Scripts stay nonce-gated with 'strict-dynamic'; no unsafe-inline or eval is introduced.
    expect(d["script-src"]).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic' https://vercel.live");
    for (const k of ["frame-ancestors", "object-src", "base-uri", "form-action"]) expect(p).toContain(`${k} '`);
  });
  it("Turnstile and the toolbar combine without dropping either", () => {
    const p = buildDocumentCsp("n", { turnstile: true, vercelToolbar: true });
    expect(p).toContain("frame-src https://challenges.cloudflare.com https://vercel.live");
  });
  it("API responses forbid everything", () => {
    expect(API_CSP).toBe("default-src 'none'; frame-ancestors 'none'");
  });
});
