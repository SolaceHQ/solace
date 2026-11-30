import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret } from "./crypto";
import { resetThrottleForTests, throttle } from "./throttle";
import { turnstileSiteKey, verifyTurnstile } from "./turnstile";

beforeEach(() => resetThrottleForTests());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("secrets at rest", () => {
  it("encrypts agent keys (authenticated: tampering is detected)", () => {
    const enc = encryptSecret("oh-key-123");
    expect(enc).not.toContain("oh-key-123");
    expect(decryptSecret(enc)).toBe("oh-key-123");
    const [v, iv, tag, body] = enc.split(".");
    const flipped = `${v}.${iv}.${tag}.${body.slice(0, -2)}${body.slice(-2) === "AA" ? "AB" : "AA"}`;
    expect(() => decryptSecret(flipped)).toThrow();
  });

  it("refuses to store agent keys in production without SOLACE_SECRET_KEY", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SOLACE_SECRET_KEY", "");
    expect(() => encryptSecret("x")).toThrow(/SOLACE_SECRET_KEY/);
  });
});

describe("throttle", () => {
  it("limits repeated actions per key", () => {
    for (let i = 0; i < 5; i++) expect(throttle("connect:ws_a", 5, 60_000).ok).toBe(true);
    const r = throttle("connect:ws_a", 5, 60_000);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSeconds).toBeGreaterThan(0);
    expect(throttle("connect:ws_b", 5, 60_000).ok).toBe(true);
  });
});

describe("Cloudflare Turnstile (optional)", () => {
  it("is off, and every check passes, until both keys are configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    expect(turnstileSiteKey()).toBeNull();
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await verifyTurnstile(null)).toEqual({ ok: true });
    expect(f).not.toHaveBeenCalled();
  });

  it("when configured, requires a token and accepts only Cloudflare's success", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
    expect(turnstileSiteKey()).toBe("site");
    expect((await verifyTurnstile(null)).ok).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false })));
    expect((await verifyTurnstile("tok")).ok).toBe(false);
    const ok = vi.fn(async (_url: string, init: RequestInit) => {
      expect(String(init.body)).toContain("secret=secret");
      return Response.json({ success: true });
    });
    vi.stubGlobal("fetch", ok);
    expect(await verifyTurnstile("tok")).toEqual({ ok: true });
    expect(ok.mock.calls[0][0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
  });
});
