import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { redact, REDACTED } from "./redact";

const cases = JSON.parse(readFileSync(join(process.cwd(), "docs/ingest/redaction-cases.json"), "utf8")) as { removed: [string, string][]; exact: [string, string][] };

describe("server-side redaction (shared cases with the Python SDK)", () => {
  it.each(cases.removed)("removes the secret from %j", (text, secret) => {
    const out = redact(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });
  it.each(cases.exact)("%j becomes %j", (text, expected) => {
    expect(redact(text)).toBe(expected);
  });
  it("is idempotent", () => {
    for (const [text] of cases.removed) expect(redact(redact(text))).toBe(redact(text));
  });
});

/**
 * The expressions redaction used until the linear rewrite (commit 9514af5), kept here only as a
 * reference: the rewrite must produce exactly what they produced. Two of them are quadratic on long
 * runs of name characters, which is why they are no longer used outside this test.
 */
const LEGACY: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\b(Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):[^/\s@]+@/gi, `$1:${REDACTED}@`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, REDACTED],
  [/\bsolace_ik_[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, REDACTED],
  [
    /(["']?)\b((?:[A-Za-z0-9_-]*[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|authorization|credentials?|private[_-]?key|session[_-]?id|cookie))\1(\s*[:=]\s*)(["']?)(?!(?:Bearer|Basic|Token|Bot)\s|\[REDACTED\])([^"'\s,;}&]+)\4/gi,
    `$1$2$1$3$4${REDACTED}$4`,
  ],
];
const legacyRedact = (text: string) => LEGACY.reduce((out, [re, repl]) => out.replace(re, repl), text);

/** Deterministic pseudo-random strings built from the pieces the two rewritten rules care about. */
function* generated(count: number, seed = 20261208): Generator<string> {
  let s = seed >>> 0;
  const rnd = (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
  const pieces = [
    "a", "Z", "q", "7", "_", "-", "+", ".", ":", "/", "//", "://", "@", " ", "\t", "\n", "'", '"', "=", ":", ",", ";", "}", "&", "?",
    "password", "PASSWORD", "Passwd", "pwd", "secret", "token", "TOKEN", "api_key", "api-key", "apikey", "access_key", "auth",
    "authorization", "credential", "credentials", "private-key", "private_key", "session_id", "cookie", "mytoken", "db_",
    "https", "postgres", "x1+y.z", "user", "pa:ss", "Bearer ", "bearer x", "[REDACTED]", "u", "p", "host", "1.2", "é", "ſ", "\u212a",
  ];
  for (let i = 0; i < count; i++) {
    let out = "";
    const len = 1 + rnd(24);
    for (let j = 0; j < len; j++) out += pieces[rnd(pieces.length)];
    yield out;
  }
}

describe("linear redaction matches the legacy expressions exactly", () => {
  const edges = [
    "postgres://app:s3cr3t@db/x",
    "HTTPS://User:Pw@Example.com",
    "1://u:p@h",
    "a1://u:p@h",
    "+.-://u:p@h",
    "x+y.z-w://u:p@h",
    "1a://u:p@h",
    "a://u:p@b://v:q@c",
    "a://u:p@://v:q@c",
    "a://u:p:q@h",
    "a://u@h",
    "a:// u:p@h",
    "a://u:p @h",
    "token=abc",
    "mytoken=abc",
    "my_token=abc",
    "my-token=abc",
    "-token=abc",
    "_token=abc",
    "--token=abc",
    "x-api-key: abc",
    "'token'='abc'",
    "'token\"='abc'",
    "\"my_token\": \"abc\"",
    "'-token'='abc'",
    "'_token'='abc'",
    "'mytoken'='abc'",
    "'token=abc",
    "token'=abc",
    "token='abc",
    "token='abc'x",
    "token = Bearer abcdefghijkl",
    "token=[REDACTED]",
    "password=a password=b",
    "password=a,password=b",
    "password=a'password=b",
    "password=password=x",
    "secretoken=abc",
    "authorization: Basic abc",
    "auth=x&token=y",
    "a=1 credentials: 'x' credential=y",
    "SESSION-ID=abc; cookie=def",
    "{\"api_key\":\"k\",\"apikey\":'k2'}",
  ];
  it.each(edges)("%j", (text) => {
    expect(redact(text)).toBe(legacyRedact(text));
  });

  it("on 20,000 generated inputs", () => {
    const mismatches: string[] = [];
    for (const text of generated(20_000)) if (redact(text) !== legacyRedact(text)) mismatches.push(text);
    expect(mismatches.slice(0, 5)).toEqual([]);
  });
});
