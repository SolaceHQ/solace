import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from "./crypto";
import { resetDbForTests, db } from "@/lib/db";
import { createUser, EmailTaken, emailSchema, passwordSchema, verifyCredentials } from "./users";
import { completePasswordReset, requestPasswordReset } from "./reset";
import { testOutbox } from "./email";
import { safeNext } from "./session";
import { throttle, resetThrottleForTests } from "./throttle";

const ENV = { ...process.env };
beforeEach(async () => {
  process.env.SOLACE_DB = "memory";
  process.env.SOLACE_TEST_OUTBOX = "1";
  await resetDbForTests();
  testOutbox().length = 0;
  resetThrottleForTests();
});
afterEach(() => {
  process.env = { ...ENV };
  vi.restoreAllMocks();
});

describe("passwords and secrets", () => {
  it("hashes with scrypt and a per-user salt, and verifies only the right password", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).toMatch(/^scrypt\$32768\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("correct horse batterY", a)).toBe(false);
    expect(await verifyPassword("anything", null)).toBe(false);
  });

  it("encrypts agent keys at rest (authenticated: tampering is detected)", () => {
    const enc = encryptSecret("oh-key-123");
    expect(enc).not.toContain("oh-key-123");
    expect(decryptSecret(enc)).toBe("oh-key-123");
    const [v, iv, tag, body] = enc.split(".");
    const flipped = `${v}.${iv}.${tag}.${body.slice(0, -2)}${body.slice(-2) === "AA" ? "AB" : "AA"}`;
    expect(() => decryptSecret(flipped)).toThrow();
  });

  it("refuses to store agent keys in production without SOLACE_SECRET_KEY", () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.SOLACE_SECRET_KEY;
    expect(() => encryptSecret("x")).toThrow(/SOLACE_SECRET_KEY/);
    vi.unstubAllEnvs();
  });
});

describe("accounts", () => {
  it("validates email and password", () => {
    expect(emailSchema.parse("  Person@Example.COM ")).toBe("person@example.com");
    expect(emailSchema.safeParse("not-an-email").success).toBe(false);
    expect(passwordSchema.safeParse("short").success).toBe(false);
    expect(passwordSchema.safeParse("          ").success).toBe(false);
    expect(passwordSchema.safeParse("long enough pw").success).toBe(true);
  });

  it("creates an account once per email, and checks credentials without revealing which part was wrong", async () => {
    await createUser("a@example.com", "first password!", "Ada");
    await expect(createUser("A@example.com", "another password", null)).rejects.toBeInstanceOf(EmailTaken);
    expect((await verifyCredentials("a@example.com", "first password!"))?.name).toBe("Ada");
    expect(await verifyCredentials("a@example.com", "wrong password!")).toBeNull();
    expect(await verifyCredentials("nobody@example.com", "first password!")).toBeNull();
  });

  it("only follows same-site relative paths after login", () => {
    expect(safeNext("/app/agents")).toBe("/app/agents");
    expect(safeNext("https://evil.example")).toBe("/app");
    expect(safeNext("//evil.example")).toBe("/app");
    expect(safeNext("/\\evil.example")).toBe("/app");
    expect(safeNext(null)).toBe("/app");
  });

  it("throttles repeated attempts per key", () => {
    for (let i = 0; i < 5; i++) expect(throttle("login:a@example.com", 5, 60_000).ok).toBe(true);
    const r = throttle("login:a@example.com", 5, 60_000);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSeconds).toBeGreaterThan(0);
    expect(throttle("login:b@example.com", 5, 60_000).ok).toBe(true);
  });
});

describe("password recovery", () => {
  const linkToken = () => /token=([A-Za-z0-9_-]+)/.exec(testOutbox().at(-1)!.text)![1];

  it("answers the same for unknown emails and sends nothing", async () => {
    expect(await requestPasswordReset("nobody@example.com", "https://app.test")).toBe(true);
    expect(testOutbox()).toHaveLength(0);
  });

  it("a reset link works once, sets the new password, and ends existing sessions", async () => {
    const u = await createUser("b@example.com", "old password 1", null);
    await (await db()).query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('h1', $1, now() + interval '1 day')", [u.id]);
    await requestPasswordReset("b@example.com", "https://app.test");
    expect(testOutbox()[0].text).toContain("https://app.test/reset-password?token=");
    const token = linkToken();
    expect(await completePasswordReset(token, "new password 2")).toMatchObject({ ok: true });
    expect(await verifyCredentials("b@example.com", "new password 2")).not.toBeNull();
    expect(await verifyCredentials("b@example.com", "old password 1")).toBeNull();
    expect(await (await db()).query("SELECT * FROM sessions WHERE user_id = $1", [u.id])).toHaveLength(0);
    expect(await completePasswordReset(token, "third password 3")).toEqual({ ok: false, reason: "used" });
  });

  it("an older link stops working when a new one is requested; unknown and expired links are refused", async () => {
    await createUser("c@example.com", "old password 1", null);
    await requestPasswordReset("c@example.com", "https://app.test");
    const first = linkToken();
    await requestPasswordReset("c@example.com", "https://app.test");
    expect(await completePasswordReset(first, "new password 2")).toEqual({ ok: false, reason: "used" });
    expect(await completePasswordReset("not-a-real-token", "new password 2")).toEqual({ ok: false, reason: "invalid" });
    const second = linkToken();
    await (await db()).query("UPDATE password_resets SET expires_at = now() - interval '1 minute'");
    expect(await completePasswordReset(second, "new password 2")).toEqual({ ok: false, reason: "expired" });
  });
});
