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
