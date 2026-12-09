import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeError, logError, type ErrorSummary } from "./logError";

/**
 * Error logs carry the error class, validated codes and validated database identifiers, and nothing
 * else. Every test plants canaries (passwords, hostnames, JSON values, quoted Postgres values, emails,
 * IPs, keys, file paths) wherever input can reach an error, and checks that none of them is logged.
 */
const CANARIES = [
  "hunter2",
  "s3cretPw",
  "openhands.internal.acme-corp.example",
  "acme-corp",
  "my private diary entry",
  "diary",
  "alice@example.com",
  "10.1.2.3",
  "2001:db8::7334",
  "solace_ik_ABCDEFGHIJKLMNOPQRSTUVWX",
  "postgres://app:pw@db",
  "/home/alice/agent.json",
  "payload-param",
  "row value",
];

const ALLOWED_KEYS = new Set(["name", "code", "severity", "constraint", "table", "column", "routine", "errors", "cause"]);
const CLASS_NAME = /^(?:[A-Z][A-Za-z0-9]{0,55}(?:Error|Exception)|AdmissionRefused|DatabaseNotConfigured|error|Error|unreadable error|null|undefined|string|number|bigint|boolean|symbol|object|function)$/;
const CODE = /^(?:[0-9A-Z]{5}|E[A-Z0-9]{2,30}|ERR_[A-Z0-9_]{2,60}|UND_ERR_[A-Z0-9_]{2,40})$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Every field of a summary is one the logger may emit, and every value passes its validator. */
function expectOnlyValidatedFields(s: ErrorSummary) {
  for (const [k, v] of Object.entries(s)) {
    expect(ALLOWED_KEYS.has(k), `unexpected field ${k}`).toBe(true);
    if (k === "name") expect(v).toMatch(CLASS_NAME);
    if (k === "code") expect(v).toMatch(CODE);
    if (k === "severity") expect(v).toMatch(/^(?:ERROR|FATAL|PANIC|WARNING|NOTICE|DEBUG|INFO|LOG)$/);
    if (["constraint", "table", "column", "routine"].includes(k)) expect(v).toMatch(IDENT);
    if (k === "errors") expect(typeof v).toBe("number");
    if (k === "cause") expectOnlyValidatedFields(v as ErrorSummary);
  }
}

/** What logError writes for `e`, as one string. */
function logged(e: unknown): string {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  logError("[test] failed", e);
  const line = err.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
  err.mockRestore();
  return line;
}

function expectNoCanary(text: string) {
  for (const c of CANARIES) expect(text, `canary ${c} leaked`).not.toContain(c);
}

const parseError = (s: string) => {
  try {
    JSON.parse(s);
  } catch (e) {
    return e;
  }
  throw new Error("expected a parse error");
};

/** A node-postgres DatabaseError, with input where Postgres puts it. */
const pgError = (message: string, over: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), {
    name: "error",
    code: "22P02",
    severity: "ERROR",
    detail: "Key (id)=(row value hunter2) already exists.",
    hint: "hint: s3cretPw",
    where: "SQL statement with row value",
    query: "INSERT INTO t VALUES ('hunter2')",
    parameters: ["payload-param", "alice@example.com"],
    schema: "public",
    file: "/home/alice/agent.json",
    ...over,
  });

const HOSTILE: [string, () => unknown][] = [
  ["a password in a message", () => new Error("login failed: password hunter2 rejected")],
  ["an unquoted password with no separator", () => new Error("my secret is hunter2")],
  ["a JSON.parse error with JSON values (short)", () => parseError('{"note":"my private diary entry","pw": hunter2}')],
  ["a JSON.parse error with JSON values (long)", () => parseError(`{"user":"alice@example.com","x": hunter2, "pad":"${"y".repeat(200)}"}`)],
  ["a quoted Postgres value", () => pgError('invalid input syntax for type uuid: "row value hunter2"')],
  ["a quoted Postgres value containing a quote", () => pgError('invalid input syntax for type uuid: "abc"def s3cretPw"')],
  ["a Postgres unique violation", () => pgError('duplicate key value violates unique constraint "workspace_sessions_pkey"', { code: "23505", constraint: "workspace_sessions_pkey", table: "workspace_sessions" })],
  ["a Postgres authentication failure", () => pgError('password authentication failed for user "hunter2"', { code: "28P01" })],
  ["a hostname in a DNS failure", () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND openhands.internal.acme-corp.example"), { code: "ENOTFOUND", hostname: "openhands.internal.acme-corp.example" }) })],
  ["an IP address", () => Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:3000"), { code: "ECONNREFUSED", address: "10.1.2.3" })],
  ["an IPv6 address", () => new Error("connect ETIMEDOUT 2001:db8::7334")],
  ["a TLS hostname mismatch", () => Object.assign(new Error("Hostname/IP does not match certificate's altnames: Host: openhands.internal.acme-corp.example"), { code: "ERR_TLS_CERT_ALTNAME_INVALID", host: "openhands.internal.acme-corp.example" })],
  ["an invalid URL", () => { try { new URL("postgres://app:pw@db:bad port"); } catch (e) { return e; } }],
  ["a database URL in a message", () => new Error("connect failed for postgres://app:pw@db/solace")],
  ["an ingestion key", () => new Error("rejected solace_ik_ABCDEFGHIJKLMNOPQRSTUVWX")],
  ["an email address", () => new Error("no workspace for alice@example.com")],
  ["a file path", () => Object.assign(new Error("ENOENT: no such file or directory, open '/home/alice/agent.json'"), { code: "ENOENT", path: "/home/alice/agent.json" })],
  ["input in the class name", () => Object.assign(new Error("x"), { name: "hunter2" })],
  ["a PascalCase password as the class name", () => Object.assign(new Error("x"), { name: "Hunter2pass" })],
  ["a hostname as the class name", () => Object.assign(new Error("x"), { name: "openhands.internal.acme-corp.example" })],
  ["input in the code", () => Object.assign(new Error("x"), { code: "hunter2" })],
  ["an uppercase five-character word as the code", () => Object.assign(new Error("x"), { code: "HUNTR" })],
  ["input in database identifiers", () => pgError("x", { constraint: "row value", table: "acme-corp.example", column: "a'b", routine: "s3cretPw()" , severity: "hunter2" })],
  ["input deeper than one cause", () => new Error("a", { cause: new Error("b", { cause: Object.assign(new Error("hunter2"), { code: "ECONNRESET", name: "SecretError" }) }) })],
  ["an AggregateError of hostile errors", () => new AggregateError([new Error("hunter2"), pgError("x")], "all failed for alice@example.com")],
  ["a thrown string", () => "password=hunter2"],
  ["a thrown object", () => ({ message: "hunter2", password: "s3cretPw" })],
];

describe("no raw input reaches the error log", () => {
  it.each(HOSTILE)("%s", (_label, make) => {
    const e = make();
    const summary = describeError(e);
    expectOnlyValidatedFields(summary);
    expect(JSON.stringify(summary)).not.toContain('"message"');
    expectNoCanary(JSON.stringify(summary));
    expectNoCanary(logged(e));
  });

  it("drops every field of 5,000 errors built from random input that is not a validated value", () => {
    let seed = 20261208;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const chars = "aZ09 _-.:@/'\"`{}=,;\n\té" + "hunter2";
    const str = () => Array.from({ length: 1 + rnd(30) }, () => chars[rnd(chars.length)]).join("");
    for (let i = 0; i < 5_000; i++) {
      const values = { name: str(), code: str(), severity: str(), constraint: str(), table: str(), column: str(), routine: str(), message: str(), detail: str() };
      const s = describeError(Object.assign(new Error(values.message), values));
      expectOnlyValidatedFields(s);
      // Whatever survived matched a strict pattern: no spaces, quotes, dots, @, slashes or newlines.
      for (const v of Object.values(s)) if (typeof v === "string" && v !== "Error") expect(v).not.toMatch(/[\s.:@/'"`{}=,;]/);
    }
  });
});

describe("what is kept", () => {
  it("the class, SQLSTATE, severity and schema names of a Postgres error", () => {
    const e = pgError('duplicate key value violates unique constraint "workspace_sessions_pkey"', { code: "23505", constraint: "workspace_sessions_pkey", table: "workspace_sessions" });
    expect(describeError(e)).toEqual({ name: "error", code: "23505", severity: "ERROR", constraint: "workspace_sessions_pkey", table: "workspace_sessions" });
  });

  it.each(["40P01", "57014", "53300", "08006", "XX000", "P0001", "ECONNRESET", "ETIMEDOUT", "ERR_INVALID_URL", "UND_ERR_CONNECT_TIMEOUT"])("the code %s", (code) => {
    expect(describeError(Object.assign(new Error("x"), { code })).code).toBe(code);
  });

  it.each(["TypeError", "SyntaxError", "AbortError", "AggregateError", "DataSourceError", "DatabaseNotConfigured", "AdmissionRefused"])("the class name %s", (name) => {
    expect(describeError(Object.assign(new Error("x"), { name })).name).toBe(name);
  });

  it("an unrecognised class name becomes Error; a non-Error value is described by its type only", () => {
    expect(describeError(Object.assign(new Error("x"), { name: "Bad name" }))).toEqual({ name: "Error" });
    expect(describeError("text")).toEqual({ name: "string" });
    expect(describeError(null)).toEqual({ name: "null" });
    expect(describeError(undefined)).toEqual({ name: "undefined" });
  });

  it("one level of cause, and the number of an AggregateError's errors", () => {
    const e = new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", cause: new Error("deeper") }) });
    expect(describeError(e)).toEqual({ name: "TypeError", cause: { name: "Error", code: "ECONNRESET" } });
    expect(describeError(new AggregateError([new Error("a"), new Error("b")]))).toEqual({ name: "AggregateError", errors: 2 });
  });
});

describe("real errors", () => {
  beforeEach(() => vi.stubEnv("SOLACE_DB", "memory"));
  afterEach(async () => {
    const { resetDbForTests } = await import("@/lib/db");
    await resetDbForTests();
    vi.unstubAllEnvs();
  });

  it.each([
    ["a value with a quote cast to uuid", `SELECT 'abc"def hunter2'::uuid`],
    ["a JSON value cast to json", `SELECT '{"pw": hunter2}'::json`],
    ["a password cast to an integer", `SELECT 's3cretPw'::int`],
  ])("an embedded-database error from %s logs no value", async (_label, sql) => {
    const { db } = await import("@/lib/db");
    const e = await (await db()).query(sql).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    const s = describeError(e);
    expectOnlyValidatedFields(s);
    expect(s.code).toMatch(/^22/);
    expectNoCanary(logged(e));
  });
});

describe("logError", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs the unchanged prefix and the JSON summary at error level", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    logError("[housekeeping] failed", pgError("canceling statement due to statement timeout", { code: "57014" }));
    expect(err).toHaveBeenCalledWith("[housekeeping] failed", '{"name":"error","code":"57014","severity":"ERROR"}');
  });

  it("logs at warn level when asked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    logError("[related] lookup:", new Error("hunter2"), "warn");
    expect(warn).toHaveBeenCalledWith("[related] lookup:", '{"name":"Error"}');
    expect(err).not.toHaveBeenCalled();
  });

  it("never throws, even on hostile errors", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const getter = new Error("x");
    Object.defineProperty(getter, "name", { get: () => { throw new Error("boom"); } });
    expect(describeError(getter)).toEqual({ name: "unreadable error" });
    const proxy = new Proxy(new Error("x"), { get: () => { throw new Error("boom"); } });
    expect(() => logError("[x]", proxy)).not.toThrow();
  });
});
