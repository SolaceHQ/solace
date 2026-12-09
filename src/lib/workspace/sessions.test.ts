import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Browsers are simulated by separate cookie jars standing in for next/headers. */
let jar = new Map<string, string>();
let requestHeaders = new Headers();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => requestHeaders,
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
class Redirect extends Error {
  constructor(public to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { resetHousekeepingForTests } = await import("@/lib/ingest/retention");
const { sha256 } = await import("@/lib/security/crypto");
const { currentWorkspace, ensureWorkspace, resolveToken, WORKSPACE_COOKIE } = await import("./identity");
const sessions = await import("./sessions");
const actions = await import("./recoveryActions");
const { addAgent, listActivity, listAgents } = await import("./service");

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
function browser(ip = "203.0.113.7") {
  jar = new Map();
  requestHeaders = new Headers({ host: "localhost:3000", "x-real-ip": ip, "user-agent": UA });
  return jar;
}
const use = (j: Map<string, string>) => void (jar = j);
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const linkToken = (link: string) => new URL(link).hash.replace("#t=", "");

beforeEach(async () => {
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  await resetDbForTests();
  resetThrottleForTests();
  resetHousekeepingForTests();
  browser();
});
afterEach(() => vi.unstubAllEnvs());

describe("transfer links", () => {
  it("attach a second browser to the same workspace with its own cookie; both keep access", async () => {
    const a = browser();
    const ws = await ensureWorkspace();
    await addAgent(ws.id, { name: "Shared agent", baseUrl: "https://oh.test", apiKey: "k-12345678" });
    const { link } = await actions.createTransferLinkAction();
    expect(link).toMatch(/^http:\/\/localhost:3000\/app\/recover#t=[A-Za-z0-9_-]{43}$/);

    const b = browser("198.51.100.4");
    await expect(actions.attachBrowserAction({}, form({ kind: "link", secret: linkToken(link!) }))).rejects.toMatchObject({ to: "/app?attached=1" });
    expect(b.get(WORKSPACE_COOKIE)).not.toBe(a.get(WORKSPACE_COOKIE));
    expect((await currentWorkspace())?.id).toBe(ws.id);
    expect((await listAgents(ws.id)).map((x) => x.name)).toEqual(["Shared agent"]);
    use(a);
    expect((await currentWorkspace())?.id).toBe(ws.id);
    const browsers = await sessions.listBrowsers(ws.id, (await currentWorkspace())!.sessionId);
    expect(browsers.map((x) => [x.via, x.current, x.label])).toEqual([["created", true, "Chrome on macOS"], ["transfer", false, "Chrome on macOS"]]);
    expect((await listActivity(ws.id)).map((x) => x.summary).join("\n")).toContain("A new browser was attached with a transfer link (Chrome on macOS)");
  });

  it("are single use, expire after 15 minutes, and are replaced by a newer link", async () => {
    browser();
    const ws = await ensureWorkspace();
    const first = await sessions.createTransferLink(ws.id, (await currentWorkspace())!.sessionId);
    expect(new Date(first.expiresAt).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(new Date(first.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 1_000);
    const second = await sessions.createTransferLink(ws.id, (await currentWorkspace())!.sessionId);
    expect(await sessions.consumeTransfer("link", first.token, "x")).toBeNull(); // replaced
    expect(await sessions.consumeTransfer("link", second.token, "x")).toMatchObject({ workspaceId: ws.id });
    expect(await sessions.consumeTransfer("link", second.token, "x")).toBeNull(); // used
    const third = await sessions.createTransferLink(ws.id, (await currentWorkspace())!.sessionId);
    await (await db()).query("UPDATE workspace_transfers SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256(third.token)]);
    expect(await sessions.consumeTransfer("link", third.token, "x")).toBeNull(); // expired
  });

  it("attach at most one browser under concurrent use", async () => {
    browser();
    const ws = await ensureWorkspace();
    const { token } = await sessions.createTransferLink(ws.id, (await currentWorkspace())!.sessionId);
    const results = await Promise.all(Array.from({ length: 8 }, () => sessions.consumeTransfer("link", token, "x")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await sessions.countBrowsers(ws.id)).toBe(2);
  });

  it("do not work for an expired workspace, and attaching never extends the workspace's life", async () => {
    browser();
    const ws = await ensureWorkspace();
    const sid = (await currentWorkspace())!.sessionId;
    await (await db()).query("UPDATE workspaces SET expires_at = now() + interval '2 days' WHERE id = $1", [ws.id]);
    const { token } = await sessions.createTransferLink(ws.id, sid);
    expect(await sessions.consumeTransfer("link", token, "x")).not.toBeNull();
    const [{ expires_at }] = await (await db()).query<{ expires_at: Date }>("SELECT expires_at FROM workspaces WHERE id = $1", [ws.id]);
    expect(new Date(expires_at).getTime() - Date.now()).toBeLessThan(3 * 86_400_000);
    const late = await sessions.createTransferLink(ws.id, sid);
    await (await db()).query("UPDATE workspaces SET expires_at = now() - interval '1 minute' WHERE id = $1", [ws.id]);
    expect(await sessions.peekTransfer("link", late.token)).toBeNull();
    expect(await sessions.consumeTransfer("link", late.token, "x")).toBeNull();
  });
});

describe("redemption is atomic", () => {
  const sessionCount = async (wsId: string) => Number((await (await db()).query<{ n: string | number }>("SELECT count(*) AS n FROM workspace_sessions WHERE workspace_id = $1", [wsId]))[0].n);
  const setup = async () => {
    browser();
    const ws = await ensureWorkspace();
    const sid = (await currentWorkspace())!.sessionId;
    return { ws, code: await sessions.createRecoveryCode(ws.id, sid), link: (await sessions.createTransferLink(ws.id, sid)).token };
  };
  afterEach(() => sessions.failRedemptionAfterConsumeForTests(false));

  it("a successful redemption marks the code used and creates exactly one session with a new token", async () => {
    const { ws, code } = await setup();
    const before = await sessionCount(ws.id);
    const used = (await sessions.consumeTransfer("code", code, "B"))!;
    expect(used).toMatchObject({ workspaceId: ws.id });
    expect(await sessionCount(ws.id)).toBe(before + 1);
    expect(await resolveToken(await db(), used.token)).toMatchObject({ id: ws.id, session_id: used.sessionId });
    const [t] = await (await db()).query<{ used_at: unknown; used_by: string }>("SELECT used_at, used_by FROM workspace_transfers WHERE kind = 'code'");
    expect(t.used_at).not.toBeNull();
    expect(t.used_by).toBe(used.sessionId);
    expect(await sessions.consumeTransfer("code", code, "C")).toBeNull();
    expect(await sessionCount(ws.id)).toBe(before + 1);
  });

  it.each(["code", "link"] as const)("a %s whose session cannot be created stays unused, and works on the next try", async (kind) => {
    const { ws, code, link } = await setup();
    const secret = kind === "code" ? code : link;
    const before = await sessionCount(ws.id);
    sessions.failRedemptionAfterConsumeForTests(true);
    await expect(sessions.consumeTransfer(kind, secret, "B")).rejects.toThrow("injected");
    expect(await sessionCount(ws.id)).toBe(before);
    expect(await sessions.peekTransfer(kind, secret)).toBe(ws.id); // not burned
    sessions.failRedemptionAfterConsumeForTests(false);
    expect(await sessions.consumeTransfer(kind, secret, "B")).toMatchObject({ workspaceId: ws.id });
    expect(await sessionCount(ws.id)).toBe(before + 1);
  });

  it("a failing session INSERT in the database rolls back the code's consumption", async () => {
    const { ws, code } = await setup();
    const d = await db();
    const before = await sessionCount(ws.id);
    await d.query("CREATE FUNCTION refuse_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'session insert refused'; END $$");
    await d.query("CREATE TRIGGER refuse_session BEFORE INSERT ON workspace_sessions FOR EACH ROW EXECUTE FUNCTION refuse_session()");
    await expect(sessions.consumeTransfer("code", code, "B")).rejects.toThrow("session insert refused");
    expect(await sessions.peekTransfer("code", code)).toBe(ws.id);
    await d.query("DROP TRIGGER refuse_session ON workspace_sessions");
    await d.query("DROP FUNCTION refuse_session()");
    expect(await sessionCount(ws.id)).toBe(before);
    expect(await sessions.consumeTransfer("code", code, "B")).toMatchObject({ workspaceId: ws.id });
  });

  it("a failed attach through the recover page leaves the browser unattached and the code usable", async () => {
    const { ws, code } = await setup();
    browser("198.51.100.20");
    sessions.failRedemptionAfterConsumeForTests(true);
    await expect(actions.attachBrowserAction({}, form({ kind: "code", secret: code }))).rejects.toThrow("injected");
    expect(jar.has(WORKSPACE_COOKIE)).toBe(false);
    sessions.failRedemptionAfterConsumeForTests(false);
    await expect(actions.attachBrowserAction({}, form({ kind: "code", secret: code }))).rejects.toMatchObject({ to: "/app?attached=1" });
    expect((await currentWorkspace())?.id).toBe(ws.id);
  });

  it("concurrent redemptions of one recovery code create one session", async () => {
    const { ws, code } = await setup();
    const before = await sessionCount(ws.id);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => sessions.consumeTransfer("code", code, `B${i}`)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await sessionCount(ws.id)).toBe(before + 1);
  });
});

describe("recovery codes", () => {
  it("are 140-bit codes shown once, accepted however they are typed, single use, and replaced by a new code", async () => {
    browser();
    const ws = await ensureWorkspace();
    const { code } = await actions.createRecoveryCodeAction();
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await sessions.recoveryCodeCreatedAt(ws.id)).not.toBeNull();
    // Only a hash is stored.
    const rows = await (await db()).query<{ token_hash: string }>("SELECT token_hash FROM workspace_transfers");
    expect(JSON.stringify(rows)).not.toContain(code!.replace(/-/g, ""));
    const typed = ` ${code!.toLowerCase().replace(/-/g, " ").replace(/0/g, "o")} `;
    expect(await sessions.peekTransfer("code", typed)).toBe(ws.id);

    const replacement = await sessions.createRecoveryCode(ws.id, (await currentWorkspace())!.sessionId);
    expect(await sessions.peekTransfer("code", code!)).toBeNull();
    browser("198.51.100.9");
    await expect(actions.attachBrowserAction({}, form({ kind: "code", secret: replacement }))).rejects.toMatchObject({ to: "/app?attached=1" });
    expect((await currentWorkspace())?.id).toBe(ws.id);
    browser("198.51.100.10");
    expect(await actions.attachBrowserAction({}, form({ kind: "code", secret: replacement }))).toMatchObject({ error: expect.stringContaining("not valid") });
    expect((await listActivity(ws.id)).map((x) => x.summary).join("\n")).toContain("attached with a recovery code");
  });

  it("guessing is rate limited per client, and malformed input never reaches the database", async () => {
    browser();
    await ensureWorkspace();
    browser("192.0.2.50");
    const bad = "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA";
    for (let i = 0; i < 10; i++) expect((await actions.attachBrowserAction({}, form({ kind: "code", secret: bad }))).error).toContain("not valid");
    expect((await actions.attachBrowserAction({}, form({ kind: "code", secret: bad }))).error).toContain("Too many attempts");
    expect(await sessions.peekTransfer("code", "short")).toBeNull();
    expect(await sessions.peekTransfer("link", "not a token")).toBeNull();
  });
});

describe("attaching a browser that already holds a workspace", () => {
  it("asks first, then moves the browser and leaves the old workspace to its other browsers", async () => {
    browser();
    const target = await ensureWorkspace();
    const { token } = await sessions.createTransferLink(target.id, (await currentWorkspace())!.sessionId);
    browser("198.51.100.20");
    const own = await ensureWorkspace();
    expect(await actions.attachBrowserAction({}, form({ kind: "link", secret: token }))).toEqual({ confirmReplace: true });
    expect(await sessions.peekTransfer("link", token)).toBe(target.id); // not used up by asking
    await expect(actions.attachBrowserAction({}, form({ kind: "link", secret: token, replace: "1" }))).rejects.toMatchObject({ to: "/app?attached=1" });
    expect((await currentWorkspace())?.id).toBe(target.id);
    expect(await sessions.countBrowsers(own.id)).toBe(0);
    expect((await listActivity(own.id)).map((x) => x.summary).join("\n")).toContain("left this workspace");
  });

  it("refuses a link for the workspace the browser already has", async () => {
    browser();
    const ws = await ensureWorkspace();
    const { token } = await sessions.createTransferLink(ws.id, (await currentWorkspace())!.sessionId);
    expect((await actions.attachBrowserAction({}, form({ kind: "link", secret: token }))).error).toContain("already attached");
  });
});

describe("revoking browsers", () => {
  it("a revoked browser loses access at once; the first browser's legacy hash is retired too", async () => {
    const a = browser();
    const ws = await ensureWorkspace();
    const aSession = (await currentWorkspace())!.sessionId;
    const { token } = await sessions.createTransferLink(ws.id, aSession);
    const b = browser("198.51.100.30");
    const attached = (await sessions.consumeTransfer("link", token, "B"))!;
    b.set(WORKSPACE_COOKIE, attached.token);
    expect((await currentWorkspace())?.id).toBe(ws.id);

    // B revokes A (the browser that created the workspace).
    await expect(actions.revokeBrowserAction(form({ sessionId: aSession }))).rejects.toMatchObject({ to: "/app/settings?browsers=revoked" });
    use(a);
    expect(await currentWorkspace()).toBeNull();
    const [{ token_hash }] = await (await db()).query<{ token_hash: string }>("SELECT token_hash FROM workspaces WHERE id = $1", [ws.id]);
    expect(token_hash).not.toBe(sha256(a.get(WORKSPACE_COOKIE)!)); // code from before sessions cannot bring A back either
    use(b);
    expect((await currentWorkspace())?.id).toBe(ws.id);
    expect(await sessions.revokeBrowser(ws.id, attached.sessionId, attached.sessionId)).toBe(false); // not itself
  });

  it("revoke all others, and detach this browser only while another remains", async () => {
    browser();
    const ws = await ensureWorkspace();
    const sid = (await currentWorkspace())!.sessionId;
    for (let i = 0; i < 3; i++) await sessions.consumeTransfer("link", (await sessions.createTransferLink(ws.id, sid)).token, `B${i}`);
    expect(await sessions.revokeOtherBrowsers(ws.id, sid)).toBe(3);
    expect(await sessions.countBrowsers(ws.id)).toBe(1);
    await expect(actions.detachBrowserAction()).rejects.toMatchObject({ to: "/app?detached=1" });
    expect((await currentWorkspace())?.id).toBe(ws.id); // the last browser cannot detach (it would orphan the workspace)
  });

  it("another workspace's browser cannot be revoked", async () => {
    browser();
    const a = await ensureWorkspace();
    const aSession = (await currentWorkspace())!.sessionId;
    browser("198.51.100.40");
    const b = await ensureWorkspace();
    expect(await sessions.revokeBrowser(b.id, (await currentWorkspace())!.sessionId, aSession)).toBe(false);
    expect(await sessions.countBrowsers(a.id)).toBe(1);
  });
});

describe("workspaces from before sessions existed", () => {
  it("are recognised by their token hash and get their first session; never once they have sessions", async () => {
    const d = await db();
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_legacy', $1, now() + interval '5 days')", [sha256("legacy-cookie-token")]);
    const r = await resolveToken(d, "legacy-cookie-token");
    expect(r).toMatchObject({ id: "ws_legacy", session_id: "wss_ws_legacy" });
    expect((await resolveToken(d, "legacy-cookie-token"))?.session_id).toBe("wss_ws_legacy");
    // Revoked: the hash still matches workspaces.token_hash only if it was not retired; even then, no fallback.
    await d.query("UPDATE workspace_sessions SET revoked_at = now() WHERE id = 'wss_ws_legacy'");
    expect(await resolveToken(d, "legacy-cookie-token")).toBeUndefined();
  });
});
