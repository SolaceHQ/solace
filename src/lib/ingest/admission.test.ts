import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Self-serve admission: open only when SOLACE_INGEST_ADMISSION=open, bounded per day (durably) and in
 * total, refused for blocked workspaces, recorded with the accepted terms version, and granting a
 * workspace nothing but its own ingestion (keys stay scoped; quotas, storage ceilings and redaction apply).
 */
let jar = new Map<string, string>();
let ip = "203.0.113.80";
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": ip }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { createKey } = await import("./keys");
const { handleIngest, resetIngestStateForTests } = await import("./service");
const { admitWorkspace, admissionOf, AdmissionRefused, TERMS_VERSION, workspaceAdmitted } = await import("./admission");
const { INGEST_SCHEMA } = await import("./contract");
const actions = await import("./actions");

const accept = () => {
  const f = new FormData();
  f.set("accept", "on");
  return f;
};
const q = async <T,>(sql: string, p: unknown[] = []) => (await (await db()).query<T>(sql, p));
let seq = 0;
async function newWs() {
  const id = `ws_adm${seq++}`;
  await q("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `h-${id}`]);
  return id;
}
const ingest = async (key: string) => {
  const ev = { schema: INGEST_SCHEMA, sdk: { name: "solace-python", version: "0.1.0" }, sent_at: new Date().toISOString(), capture: { inputs: false, outputs: false, errors: false, messages: false }, events: [{ event_id: `e${seq++}xxxxxxxx`, run_id: `r${seq}`, seq: 0, type: "run.start", ts: new Date().toISOString(), name: "x" }] };
  const r = await handleIngest(new Request("http://t/api/v1/ingest", { method: "POST", body: JSON.stringify(ev), headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-real-ip": "198.51.100.7" } }));
  return { status: r.status, body: (await r.json()) as { accepted?: number; error?: { code: string } } };
};

beforeEach(async () => {
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  vi.stubEnv("SOLACE_INGEST_ENABLED", "1");
  vi.stubEnv("SOLACE_INGEST_ADMISSION", "open");
  vi.stubEnv("SOLACE_INGEST_WORKSPACES", "none");
  vi.stubEnv("SOLACE_INGEST_BLOCKED", "");
  await resetDbForTests();
  resetThrottleForTests();
  resetIngestStateForTests();
  jar = new Map();
  ip = `203.0.113.${80 + (seq % 100)}`;
});
afterEach(() => vi.unstubAllEnvs());

describe("self-serve sign-up (joinSdkAction)", () => {
  it("creates the workspace, admits it with the terms version, and its key can ingest", async () => {
    await expect(actions.joinSdkAction({}, accept())).rejects.toMatchObject({ to: "/app/sdk?joined=1" });
    const [ws] = await q<{ id: string }>("SELECT id FROM workspaces");
    expect(await workspaceAdmitted(ws.id)).toBe(true);
    expect(await admissionOf(ws.id)).toMatchObject({ via: "self-serve", termsVersion: TERMS_VERSION });
    const key = (await actions.createKeyAction({}, (() => { const f = new FormData(); f.set("label", "laptop"); return f; })())).secret!;
    expect((await ingest(key)).body.accepted).toBe(1);
    const [a] = await q<{ kind: string }>("SELECT kind FROM activity WHERE kind = 'ingest-admitted'");
    expect(a).toBeTruthy();
  });

  it("requires accepting the terms and privacy policy", async () => {
    expect(await actions.joinSdkAction({}, new FormData())).toEqual({ error: "Accept the terms and the privacy policy to continue." });
    expect(await q("SELECT * FROM workspaces")).toHaveLength(0);
  });

  it("is refused unless SOLACE_INGEST_ADMISSION=open, and with ingestion off", async () => {
    vi.stubEnv("SOLACE_INGEST_ADMISSION", "");
    expect((await actions.joinSdkAction({}, accept())).error).toMatch(/not open/);
    vi.stubEnv("SOLACE_INGEST_ADMISSION", "open");
    vi.stubEnv("SOLACE_INGEST_ENABLED", "");
    expect((await actions.joinSdkAction({}, accept())).error).toMatch(/not open/);
    expect(await q("SELECT * FROM ingest_admissions")).toHaveLength(0);
  });

  it("is throttled per client", async () => {
    const out = [];
    for (let i = 0; i < 7; i++) {
      jar = new Map(); // a new browser each time, same network
      out.push(await actions.joinSdkAction({}, accept()).catch((e: { to?: string }) => e.to));
    }
    expect(out.filter((o) => o === "/app/sdk?joined=1")).toHaveLength(5);
    expect(out.filter((o) => typeof o === "object" && /Too many sign-ups/.test((o as { error: string }).error))).toHaveLength(2);
  });
});

describe("admission caps and controls", () => {
  it("is idempotent and counted once", async () => {
    const ws = await newWs();
    expect((await admitWorkspace(ws)).already).toBe(false);
    expect((await admitWorkspace(ws)).already).toBe(true);
    const [u] = await q<{ admissions: number }>("SELECT admissions FROM ingest_admission_usage");
    expect(Number(u.admissions)).toBe(1);
  });

  it("enforces the daily limit, also after admitted workspaces are deleted", async () => {
    vi.stubEnv("SOLACE_INGEST_DAILY_ADMISSIONS", "2");
    const a = await newWs();
    await admitWorkspace(a);
    await admitWorkspace(await newWs());
    await q("DELETE FROM workspaces WHERE id = $1", [a]); // deleting does not give the slot back today
    await expect(admitWorkspace(await newWs())).rejects.toMatchObject({ reason: "daily-limit" });
  });

  it("enforces the total capacity, under concurrency", async () => {
    vi.stubEnv("SOLACE_INGEST_MAX_WORKSPACES", "3");
    const ids = await Promise.all(Array.from({ length: 8 }, () => newWs()));
    const results = await Promise.allSettled(ids.map((id) => admitWorkspace(id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof AdmissionRefused && r.reason.reason === "capacity")).toHaveLength(5);
    expect(await q("SELECT * FROM ingest_admissions")).toHaveLength(3);
  });

  it("a blocked workspace cannot sign up, and an admitted one is refused at once when blocked", async () => {
    const ws = await newWs();
    await admitWorkspace(ws);
    const { secret } = await createKey(ws, "k");
    expect((await ingest(secret)).status).toBe(200);
    vi.stubEnv("SOLACE_INGEST_BLOCKED", `ws_other,${ws}`);
    expect(await ingest(secret)).toMatchObject({ status: 403, body: { error: { code: "INGEST_NOT_ENABLED" } } });
    await expect(admitWorkspace(await newWs().then(async (id) => (vi.stubEnv("SOLACE_INGEST_BLOCKED", id), id)))).rejects.toMatchObject({ reason: "blocked" });
  });

  it("the operator allowlist still admits, and admission is deleted with the workspace", async () => {
    const listed = await newWs();
    vi.stubEnv("SOLACE_INGEST_WORKSPACES", listed);
    expect(await workspaceAdmitted(listed)).toBe(true);
    const ws = await newWs();
    await admitWorkspace(ws);
    await q("DELETE FROM workspaces WHERE id = $1", [ws]);
    expect(await q("SELECT * FROM ingest_admissions")).toHaveLength(0);
  });

  it("a non-admitted workspace's key is refused; another workspace's admission does not help it", async () => {
    const admitted = await newWs();
    const other = await newWs();
    await admitWorkspace(admitted);
    const { secret } = await createKey(other, "k");
    expect(await ingest(secret)).toMatchObject({ status: 403, body: { error: { code: "INGEST_NOT_ENABLED" } } });
  });

  it("the global byte ceiling pauses ingestion", async () => {
    const ws = await newWs();
    await admitWorkspace(ws);
    const { secret } = await createKey(ws, "k");
    expect((await ingest(secret)).status).toBe(200);
    resetIngestStateForTests();
    vi.stubEnv("SOLACE_INGEST_GLOBAL_BYTES", "1");
    expect(await ingest(secret)).toMatchObject({ status: 503, body: { error: { code: "INGEST_PAUSED" } } });
  });
});
