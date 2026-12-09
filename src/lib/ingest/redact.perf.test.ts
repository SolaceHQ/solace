import { describe, expect, it } from "vitest";
import { MAX_CONTENT_CHARS } from "./contract";
import { redact } from "./redact";

/**
 * Redaction runs on every content field of every ingested event, so its runtime must stay linear in
 * the input. Before the rewrite, the inputs below took roughly 0.6 s (32,000 characters) and 2.4 s
 * (64,000 characters) each, and one crafted 512 KB batch about 2.6 s. The limits here are about ten
 * times what linear code needs on a slow machine, and far below what quadratic code needs.
 */
const rep = (s: string, n: number) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
const elapsed = (f: () => void) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

const ADVERSARIAL: Record<string, (n: number) => string> = {
  letters: (n) => rep("a", n),
  "upper case": (n) => rep("A", n),
  "letters and hyphens": (n) => rep("a-", n),
  "letters and underscores": (n) => rep("a_", n),
  "name characters, then a separator": (n) => rep("a-b_c", n) + "=",
  "a scheme, then letters": (n) => "x://" + rep("a", n),
  "a scheme and user, then letters": (n) => "x://u:" + rep("a", n),
  "repeated schemes": (n) => rep("x://", n),
  "repeated user:password pieces": (n) => "x://" + rep("u:", n),
  "repeated secret words": (n) => rep("password_", n),
  "repeated keys without values": (n) => rep("token=", n),
  "repeated quoted keys": (n) => rep("'token'", n),
  "unclosed quoted value": (n) => "token='" + rep("a", n),
  "key, then many spaces": (n) => "token" + rep(" ", n) + "x",
  "repeated token prefixes": (n) => rep("sk-", n),
  "repeated JWT starts": (n) => rep("eyJaaaaa.", n),
  "repeated PEM starts": (n) => rep("-----BEGIN ", n),
};

describe("redaction runtime is linear", () => {
  it.each(Object.keys(ADVERSARIAL))("64,000 characters of %s in under 200 ms", (name) => {
    const text = ADVERSARIAL[name](64_000);
    redact(text.slice(0, 1_000)); // warm up the expressions
    expect(elapsed(() => redact(text))).toBeLessThan(200);
  });

  it("a crafted maximum-size batch (62 fields of the maximum length) in under 500 ms", () => {
    const fields = Object.values(ADVERSARIAL).map((g) => g(MAX_CONTENT_CHARS));
    const ms = elapsed(() => {
      for (let i = 0; i < 62; i++) redact(fields[i % fields.length]);
    });
    expect(ms).toBeLessThan(500);
  });

  it("ordinary text of the maximum length is still redacted", () => {
    const text = rep("deploy with token=abc and postgres://app:pw@db ", MAX_CONTENT_CHARS);
    const out = redact(text);
    expect(out).not.toContain("token=abc");
    expect(out).not.toContain(":pw@");
    expect(out).toContain("token=[REDACTED]");
  });
});
