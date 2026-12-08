import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError, logError, sanitizeErrorMessage } from "./logError";

/** A pg DatabaseError as node-postgres builds it: row values live in detail, where and the query. */
function pgError(over: Record<string, unknown> = {}) {
  return Object.assign(new Error('duplicate key value violates unique constraint "workspace_sessions_pkey"'), {
    name: "DatabaseError",
    code: "23505",
    severity: "ERROR",
    constraint: "workspace_sessions_pkey",
    table: "workspace_sessions",
    schema: "public",
    detail: "Key (id)=(wss_secret_row_value) already exists.",
    hint: "hint with user data",
    where: "PL/pgSQL function with user data",
    query: "INSERT INTO workspace_sessions VALUES ('payload')",
    parameters: ["payload-param"],
    ...over,
  });
}

afterEach(() => vi.restoreAllMocks());

describe("describeError", () => {
  it("keeps the SQLSTATE and schema names of a Postgres error, never its detail, hint, where, query or parameters", () => {
    const s = describeError(pgError());
    expect(s).toMatchObject({ name: "DatabaseError", code: "23505", severity: "ERROR", constraint: "workspace_sessions_pkey", table: "workspace_sessions" });
    const json = JSON.stringify(s);
    for (const leak of ["wss_secret_row_value", "hint with user data", "user data", "payload", "INSERT"]) expect(json).not.toContain(leak);
    // The quoted constraint name in the message is removed too (quotes can carry values).
    expect(s.message).toBe('duplicate key value violates unique constraint "…"');
  });

  it("keeps Node system codes", () => {
    const e = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" });
    expect(describeError(e)).toEqual({ name: "Error", code: "ECONNREFUSED", message: "connect ECONNREFUSED [ip]:5432" });
  });

  it("drops fields that are not plain identifiers or known codes", () => {
    const s = describeError(pgError({ code: "not a code; DROP", table: "x y", constraint: "a'b", severity: "user text", name: "Bad name with spaces" }));
    expect(s).toEqual({ name: "Error", message: expect.any(String) });
  });

  it("describes non-Error values by type only", () => {
    expect(describeError("token=abc")).toEqual({ name: "string" });
    expect(describeError({ password: "x" })).toEqual({ name: "object" });
    expect(describeError(null)).toEqual({ name: "null" });
    expect(describeError(undefined)).toEqual({ name: "undefined" });
  });

  it("follows cause one level and counts an AggregateError's errors", () => {
    const inner = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", cause: new Error("deeper") });
    const s = describeError(new TypeError("fetch failed", { cause: inner }));
    expect(s).toEqual({ name: "TypeError", message: "fetch failed", cause: { name: "Error", code: "ECONNRESET", message: "read ECONNRESET" } });
    expect(describeError(new AggregateError([new Error("a"), new Error("b")], "all failed"))).toMatchObject({ name: "AggregateError", errors: 2 });
  });

  it("never throws, even on hostile errors", () => {
    const hostile = new Error("x");
    Object.defineProperty(hostile, "message", { get: () => { throw new Error("boom"); } });
    expect(describeError(hostile)).toEqual({ name: "unreadable error" });
    const proxy = new Proxy(new Error("x"), { get: () => { throw new Error("boom"); } });
    expect(() => describeError(proxy)).not.toThrow();
  });
});

describe("sanitizeErrorMessage", () => {
  it.each([
    ["a bearer token", "upstream said: Authorization Bearer abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnopqrstuvwxyz0123"],
    ["a database URL password", "connect failed for postgres://app:hunter2pw@db.internal:5432/solace", "hunter2pw"],
    ["an ingestion key", "bad key solace_ik_ABCDEFGHIJKLMNOPQRSTUVWX", "solace_ik_ABCDEFGHIJKLMNOPQRSTUVWX"],
    ["a recovery-code-like string", "code ABCD-EFGH-JKLM-NPQR-STUV-WXYZ rejected", "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ"],
    ["a secret key=value pair", "config error: secret=s3cr3tv4lue", "s3cr3tv4lue"],
    ["a PEM private key", "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----", "MIIEvQIBADANBg"],
    ["a long hex private key", "invalid key 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318", "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318"],
    ["an email address", "no workspace for someone@example.com", "someone@example.com"],
    ["an IPv4 address", "timeout from 203.0.113.77", "203.0.113.77"],
    ["an IPv6 address", "timeout from 2001:db8::8a2e:370:7334", "2001:db8::8a2e:370:7334"],
    ["a quoted input (JSON.parse)", `Unexpected token 'p', "password: hunter2" is not valid JSON`, "hunter2"],
    ["a quoted value (Postgres)", "invalid input syntax for type uuid: \"user-supplied-value\"", "user-supplied-value"],
  ])("removes %s", (_label, message, secret) => {
    expect(sanitizeErrorMessage(message)).not.toContain(secret);
  });

  it("keeps ordinary diagnostic text", () => {
    expect(sanitizeErrorMessage("canceling statement due to statement timeout")).toBe("canceling statement due to statement timeout");
    expect(sanitizeErrorMessage("relation \"workspaces\" does not exist")).toBe('relation "…" does not exist');
  });

  it("removes control characters and caps the length at 300", () => {
    expect(sanitizeErrorMessage("line one\nline\u0000two\r\n")).toBe("line one line two");
    expect(sanitizeErrorMessage("word ".repeat(1_000)).length).toBeLessThanOrEqual(300);
  });

  it("stays fast on long adversarial messages", () => {
    const t = performance.now();
    sanitizeErrorMessage("a-".repeat(50_000) + "'".repeat(10_000) + "1.".repeat(20_000) + "a:".repeat(20_000));
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe("logError", () => {
  it("logs the unchanged prefix and a JSON summary at error level", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    logError("[housekeeping] failed", pgError({ code: "57014", message: "canceling statement due to statement timeout" }));
    expect(err).toHaveBeenCalledTimes(1);
    const [prefix, json] = err.mock.calls[0] as [string, string];
    expect(prefix).toBe("[housekeeping] failed");
    expect(JSON.parse(json)).toMatchObject({ name: "DatabaseError", code: "57014", message: "canceling statement due to statement timeout" });
    expect(json).not.toContain("wss_secret_row_value");
  });

  it("logs at warn level when asked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    logError("[related] lookup:", new Error("x"), "warn");
    expect(warn).toHaveBeenCalledWith("[related] lookup:", '{"name":"Error","message":"x"}');
    expect(err).not.toHaveBeenCalled();
  });

  it("never throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const proxy = new Proxy(new Error("x"), { get: () => { throw new Error("boom"); } });
    expect(() => logError("[x]", proxy)).not.toThrow();
  });
});
