import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, resetDbForTests } from "@/lib/db";
import { resetThrottleForTests } from "@/lib/security/throttle";
import { getInvestigation, listActivity, listInvestigations, listSignals, sourceLabel } from "@/lib/workspace/service";
import type { AgentReport } from "@/lib/agents/types";
import { createKey, listKeys, revokeKey, rotateKey, authenticateKey, KeyLimitReached } from "./keys";
import { handleIngest, resetIngestStateForTests } from "./service";
import { resetHousekeepingForTests, runHousekeeping } from "./retention";
import { buildRunInvestigation, listRuns, refreshIfStale } from "./runs";
import { INGEST_SCHEMA, type IngestResult } from "./contract";
import { ingestLimits } from "./limits";
import { drainDeferredForTests } from "@/lib/server/defer";

const ENV = { ...process.env };
let wsSeq = 0;
async function newWorkspace() {
  const id = `ws_ing${wsSeq++}`;
  await (await db()).query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `hash-${id}`]);
  return id;
}

let idSeq = 0;
const eid = () => `evt${String(idSeq++).padStart(8, "0")}`;
const T0 = Date.now() - 60_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

type Ev = Record<string, unknown>;
const CAPTURE_OFF = { inputs: false, outputs: false, errors: false, messages: false };
const envelope = (events: Ev[], extra: Record<string, unknown> = {}) => ({ schema: INGEST_SCHEMA, sdk: { name: "solace-python", version: "0.1.0" }, sent_at: new Date().toISOString(), capture: CAPTURE_OFF, events, ...extra });

async function post(key: string | null, body: unknown, headers: Record<string, string> = {}, opts: { noWait?: boolean } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const res = await handleIngest(
    new Request("http://solace.test/api/v1/ingest", { method: "POST", body: text, headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } }),
  );
  // Report builds and housekeeping run after the response (see lib/server/defer); wait for them, as a
  // client looking a moment later would see their result. postNoWait() observes the response alone.
  if (!opts.noWait) await drainDeferredForTests();
  return { status: res.status, body: (await res.json()) as IngestResult & { error?: { code: string; message: string; retryAfterSeconds?: number } }, headers: res.headers };
}

/** A failing run: permission error twice, then success; a shell test command failing; run ends failed. */
function failingRun(run = "run-1") {
  let seq = 0;
  const e = (x: Ev) => ({ event_id: eid(), run_id: run, seq: seq++, ...x });
  return [
    e({ type: "run.start", ts: at(0), name: "fix tests", agent: "builder", model: "model-x" }),
    e({ type: "tool.start", ts: at(1), span_id: "a1", tool: "write_file", kind: "file", fingerprint: "f".repeat(32) }),
    e({ type: "tool.end", ts: at(2), span_id: "a1", status: "failed", error: { type: "PermissionError" } }),
    e({ type: "tool.start", ts: at(3), span_id: "a2", tool: "write_file", kind: "file", fingerprint: "f".repeat(32) }),
    e({ type: "tool.end", ts: at(4), span_id: "a2", status: "succeeded" }),
    e({ type: "tool.start", ts: at(5), span_id: "a3", tool: "bash", kind: "shell", fingerprint: "a".repeat(32) }),
    e({ type: "tool.end", ts: at(7), span_id: "a3", status: "failed", exit_code: 1 }),
    e({ type: "run.end", ts: at(8), status: "failed", error: { type: "MaxIterations" }, dropped: 0 }),
  ];
}

let ws: string;
let key: string;
beforeEach(async () => {
  process.env.SOLACE_DB = "memory";
  process.env.SOLACE_INGEST_ENABLED = "1";
  process.env.SOLACE_INGEST_WORKSPACES = "*";
  await resetDbForTests();
  resetThrottleForTests();
  resetIngestStateForTests();
  resetHousekeepingForTests();
  ws = await newWorkspace();
  key = (await createKey(ws, "test")).secret;
});
afterEach(() => {
  process.env = { ...ENV };
  vi.useRealTimers();
});

describe("availability: off by default, invite-only", () => {
  it("the endpoint does not exist unless SOLACE_INGEST_ENABLED=1", async () => {
    delete process.env.SOLACE_INGEST_ENABLED;
    const r = await post(key, envelope(failingRun()));
    expect(r.status).toBe(404);
    expect(r.body.error?.code).toBe("INGEST_DISABLED");
  });

  it("only workspaces on SOLACE_INGEST_WORKSPACES may ingest", async () => {
    process.env.SOLACE_INGEST_WORKSPACES = "ws_someone_else";
    expect((await post(key, envelope(failingRun()))).body.error?.code).toBe("INGEST_NOT_ENABLED");
    process.env.SOLACE_INGEST_WORKSPACES = `ws_x, ${ws}`;
    expect((await post(key, envelope(failingRun()))).status).toBe(200);
    process.env.SOLACE_INGEST_WORKSPACES = "";
    expect((await post(key, envelope(failingRun("r2")))).status).toBe(403);
  });
});

describe("keys: write-only, scoped, revocable", () => {
  it("only the hash is stored; the key is shown once and recognisable by its prefix", async () => {
    const { key: k, secret } = await createKey(ws, "ci");
    expect(secret).toMatch(/^solace_ik_[A-Za-z0-9_-]{43}$/);
    const rows = await (await db()).query<{ token_hash: string; prefix: string }>("SELECT token_hash, prefix FROM ingest_keys WHERE id = $1", [k.id]);
    expect(rows[0].token_hash).not.toContain(secret.slice(10));
    expect(rows[0].token_hash).toHaveLength(64);
    expect(secret.startsWith(rows[0].prefix)).toBe(true);
    expect(JSON.stringify(await listKeys(ws))).not.toContain(secret);
  });

  it("missing, malformed, unknown, revoked keys and expired workspaces are refused alike", async () => {
    for (const k of [null, "nope", `solace_ik_${"x".repeat(43)}`]) expect((await post(k, envelope(failingRun()))).body.error?.code).toBe("UNAUTHENTICATED");
    const { key: k2, secret } = await createKey(ws, "temp");
    expect((await post(secret, envelope(failingRun("r-a")))).status).toBe(200);
    await revokeKey(ws, k2.id);
    expect((await post(secret, envelope(failingRun("r-b")))).status).toBe(401);
    await (await db()).query("UPDATE workspaces SET expires_at = now() - interval '1 second' WHERE id = $1", [ws]);
    expect((await post(key, envelope(failingRun("r-c")))).status).toBe(401);
  });

  it("rotation issues a new key and revokes the old one; another workspace cannot revoke or rotate it", async () => {
    const other = await newWorkspace();
    const { key: k } = await createKey(ws, "deploy");
    expect(await revokeKey(other, k.id)).toBeNull();
    expect(await rotateKey(other, k.id)).toBeNull();
    const rotated = (await rotateKey(ws, k.id))!;
    expect(rotated.revoked.revokedAt).not.toBeNull();
    expect(rotated.key.label).toBe("deploy");
    expect(await authenticateKey(rotated.secret)).toMatchObject({ workspaceId: ws });
  });

  it("rotation regression: the old key stops working, the new key ingests, and rotation is atomic and single-use", async () => {
    const { key: k, secret: oldSecret } = await createKey(ws, "release-bot");
    expect((await post(oldSecret, envelope(failingRun("r-before")))).status).toBe(200);
    const rotated = (await rotateKey(ws, k.id))!;
    expect(rotated.secret).toMatch(/^solace_ik_[A-Za-z0-9_-]{43}$/);
    expect(rotated.secret).not.toBe(oldSecret);
    expect(rotated.key.id).not.toBe(k.id);
    expect(rotated.key.prefix).toBe(rotated.secret.slice(0, 16));
    expect(rotated.revoked.id).toBe(k.id);
    // Old key invalidated: refused before anything is stored.
    const refused = await post(oldSecret, envelope(failingRun("r-old")));
    expect(refused.status).toBe(401);
    expect(refused.body.error?.code).toBe("UNAUTHENTICATED");
    // New key usable: accepted into the same workspace, attributed to the new key.
    const ok = await post(rotated.secret, envelope(failingRun("r-new")));
    expect(ok.status).toBe(200);
    expect(ok.body.accepted).toBeGreaterThan(0);
    const keys = await listKeys(ws);
    const fresh = keys.find((x) => x.id === rotated.key.id)!;
    expect(fresh.revokedAt).toBeNull();
    expect(fresh.acceptedEvents).toBe(ok.body.accepted);
    expect(keys.find((x) => x.id === k.id)!.revokedAt).not.toBeNull();
    expect((await listRuns(ws)).map((r) => r.runId).sort()).toEqual(["r-before", "r-new"]);
    // A revoked key cannot be rotated again, and concurrent rotations of one key issue one new key.
    expect(await rotateKey(ws, k.id)).toBeNull();
    const { key: k2 } = await createKey(ws, "ci");
    const both = await Promise.all([rotateKey(ws, k2.id), rotateKey(ws, k2.id)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect((await listKeys(ws)).filter((x) => x.label === "ci" && !x.revokedAt)).toHaveLength(1);
  });

  it("rotation works when the workspace is at its active-key limit (one out, one in)", async () => {
    const keys = [];
    const max = ingestLimits().maxActiveKeys;
    for (let i = 0; i < max - 1; i++) keys.push((await createKey(ws, `k${i}`)).key); // plus the key from beforeEach: at the limit
    const rotated = (await rotateKey(ws, keys[0].id))!;
    expect(await authenticateKey(rotated.secret)).toMatchObject({ workspaceId: ws });
    expect((await listKeys(ws)).filter((x) => !x.revokedAt)).toHaveLength(max);
  });

  it("at most three active keys per workspace (the approved beta default)", async () => {
    expect(ingestLimits().maxActiveKeys).toBe(3);
    for (let i = 0; i < 2; i++) await createKey(ws, `k${i}`);
    await expect(createKey(ws, "fourth")).rejects.toBeInstanceOf(KeyLimitReached);
  });

  it("a key writes only to its own workspace, and the response carries no workspace data", async () => {
    const other = await newWorkspace();
    const otherKey = (await createKey(other, "other")).secret;
    const events = failingRun("shared-run-id");
    const a = await post(key, envelope(events));
    // The same event ids and run id in another workspace are independent, not duplicates.
    const b = await post(otherKey, envelope(events));
    expect([a.body.accepted, b.body.accepted]).toEqual([8, 8]);
    expect(Object.keys(a.body).sort()).toEqual(["accepted", "duplicates", "min_flush_interval_ms", "rejected", "schema"]);
    const counts = await (await db()).query<{ workspace_id: string; n: string | number }>("SELECT workspace_id, count(*) AS n FROM ingest_events GROUP BY workspace_id ORDER BY workspace_id");
    expect(counts.map((c) => [c.workspace_id, Number(c.n)])).toEqual([[ws, 8], [other, 8]].sort());
    expect((await listRuns(other))[0].investigationId).not.toBe((await listRuns(ws))[0].investigationId);
  });

  it("ingestion never extends the workspace's expiry (only its browser does)", async () => {
    const before = (await (await db()).query<{ expires_at: Date }>("SELECT expires_at FROM workspaces WHERE id = $1", [ws]))[0].expires_at;
    await post(key, envelope(failingRun()));
    const after = (await (await db()).query<{ expires_at: Date }>("SELECT expires_at FROM workspaces WHERE id = $1", [ws]))[0].expires_at;
    expect(new Date(after).getTime()).toBe(new Date(before).getTime());
  });
});

describe("requests: media type, size, envelope", () => {
  it("refuses other media types, oversized bodies, bad JSON, unknown schemas and oversized batches", async () => {
    expect((await post(key, envelope(failingRun()), { "content-type": "text/plain" })).body.error?.code).toBe("UNSUPPORTED_MEDIA_TYPE");
    process.env.SOLACE_INGEST_MAX_BODY_BYTES = "500";
    expect((await post(key, envelope(failingRun()))).body.error?.code).toBe("PAYLOAD_TOO_LARGE");
    delete process.env.SOLACE_INGEST_MAX_BODY_BYTES;
    expect((await post(key, "{not json")).body.error?.code).toBe("INVALID_JSON");
    const bad = await post(key, { ...envelope(failingRun()), schema: "solace.ingest.v0" });
    expect(bad.body.error).toMatchObject({ code: "INVALID_ENVELOPE", message: expect.stringContaining("solace.ingest.v1") });
    expect((await post(key, { ...envelope([]) })).body.error?.code).toBe("INVALID_ENVELOPE");
    process.env.SOLACE_INGEST_MAX_BATCH = "3";
    expect((await post(key, envelope(failingRun()))).body.error?.code).toBe("TOO_MANY_EVENTS");
  });

  it("request-level refusals are recorded on the key for the dashboard", async () => {
    await post(key, "{not json");
    expect((await listKeys(ws))[0].lastRejection).toMatch(/^INVALID_JSON at /);
  });
});

describe("events: validated one by one, idempotent", () => {
  it("rejects invalid events individually and stores the rest", async () => {
    const good = failingRun();
    const r = await post(key, envelope([
      ...good,
      { event_id: "short", run_id: "run-1", seq: 99, ts: at(9), type: "message", role: "user", text: "x" },
      { event_id: eid(), run_id: "run-1", seq: 100, ts: "yesterday", type: "message", role: "user", text: "x" },
      { event_id: eid(), run_id: "run-1", seq: 101, ts: at(9), type: "teleport" },
      { event_id: eid(), run_id: "run-1", seq: 102, ts: new Date(Date.now() + 3 * 86_400_000).toISOString(), type: "message", role: "user", text: "x" },
      { event_id: eid(), run_id: "run-1", seq: 103, ts: at(9), type: "message", role: "user", text: "y".repeat(40_000) },
    ]));
    expect(r.status).toBe(200);
    expect(r.body.accepted).toBe(good.length);
    expect(r.body.rejected.map((x) => [x.index, x.code])).toEqual([
      [8, "INVALID_EVENT"],
      [9, "INVALID_EVENT"],
      [10, "INVALID_EVENT"],
      [11, "TIMESTAMP_OUT_OF_RANGE"],
      [12, "EVENT_TOO_LARGE"],
    ]);
    expect(r.body.rejected[0].message).toMatch(/^event_id: /);
    expect((await listKeys(ws))[0]).toMatchObject({ acceptedEvents: 8, rejectedEvents: 5, lastRejection: expect.stringMatching(/^EVENT_TOO_LARGE/) });
  });

  it("a retried batch is acknowledged as duplicates and changes nothing", async () => {
    const events = failingRun();
    const first = await post(key, envelope(events));
    const inv = (await listRuns(ws))[0].investigationId!;
    const report1 = JSON.stringify((await getInvestigation(ws, inv))!.report!.findings);
    const again = await post(key, envelope(events));
    expect([first.body.accepted, again.body.accepted, again.body.duplicates]).toEqual([8, 0, 8]);
    expect((await listRuns(ws))[0]).toMatchObject({ events: 8, investigationId: inv });
    expect(JSON.stringify((await getInvestigation(ws, inv))!.report!.findings)).toBe(report1);
    // Duplicates inside one batch too.
    const dup = await post(key, envelope([events[0], events[0]].map((e) => ({ ...e, event_id: "dupdupdup1" }))));
    expect([dup.body.accepted, dup.body.duplicates]).toEqual([1, 1]);
  });

  it("a reused event id with different content is a conflict, not a silent overwrite", async () => {
    const [start] = failingRun();
    await post(key, envelope([start]));
    const r = await post(key, envelope([{ ...start, name: "something else" }]));
    expect(r.body.rejected).toEqual([{ index: 0, event_id: start.event_id, code: "EVENT_ID_CONFLICT", message: expect.any(String) }]);
    // Unknown fields are ignored (forward compatibility) and do not make a retry a conflict.
    expect((await post(key, envelope([{ ...start, future_field: 1 }]))).body.duplicates).toBe(1);
  });
});

describe("runs: completion, late events, investigations", () => {
  it("builds one investigation when the run ends, from recorded fields only", async () => {
    await post(key, envelope(failingRun()));
    const [run] = await listRuns(ws);
    expect(run).toMatchObject({ state: "ended", endStatus: "failed", events: 8, missing: 0, name: "fix tests", agent: "builder", sdk: "solace-python/0.1.0" });
    const inv = (await getInvestigation(ws, run.investigationId!))!;
    expect(inv).toMatchObject({ name: "fix tests", sourceRef: "run-1", status: "completed", executionStatus: "failed" });
    const rep = inv.report as AgentReport;
    expect(rep.framework).toBe("solace-sdk");
    expect(rep.outcome?.status).toBe("failed");
    expect(rep.findings.map((f) => [f.rule, f.category])).toEqual([
      ["run-ended-with-error", undefined],
      ["unresolved-failure", "command-failed"],
      ["recovered-failure", "permission"],
    ]);
    // The repeat was recognised from the fingerprint, without content.
    expect(rep.stats).toMatchObject({ toolCalls: 3, failures: 2, retries: 1 });
    expect(rep.limitations.join(" ")).toContain("Content capture was off");
    expect((await listActivity(ws))[0].summary).toMatch(/^Investigated SDK run "fix tests"/);
  });

  it("the first run.end wins; a different later one is ignored and disclosed", async () => {
    const events = failingRun();
    await post(key, envelope(events));
    await post(key, envelope([{ event_id: eid(), run_id: "run-1", seq: 8, ts: at(9), type: "run.end", status: "succeeded" }]));
    const [run] = await listRuns(ws);
    expect(run).toMatchObject({ endStatus: "failed", conflictingEnds: 1, lateEvents: 1 });
    await refreshIfStale(ws, run.investigationId!); // within a minute of the last build: nothing yet
    await (await db()).query("UPDATE ingest_runs SET built_at = now() - interval '2 minutes'");
    await refreshIfStale(ws, run.investigationId!);
    const rep = (await getInvestigation(ws, run.investigationId!))!.report!;
    expect(rep.outcome?.status).toBe("failed");
    expect(rep.limitations.join(" ")).toMatch(/1 further run end event was received and ignored/);
    expect(rep.limitations.join(" ")).toMatch(/Updated with 1 event received after the run's end/);
  });

  it("late events are accepted within the grace window and refused after it", async () => {
    await post(key, envelope(failingRun()));
    const late = { event_id: eid(), run_id: "run-1", seq: 8, ts: at(10), type: "error", error: { type: "LateWarning" } };
    expect((await post(key, envelope([late]))).body.accepted).toBe(1);
    await (await db()).query("UPDATE ingest_runs SET end_received_at = now() - interval '25 hours'");
    const r = await post(key, envelope([{ ...late, event_id: eid(), seq: 9 }]));
    expect(r.body.rejected[0].code).toBe("RUN_CLOSED");
  });

  it("a run without an end has an unknown outcome until it ends; 'investigate now' works on it", async () => {
    const events = failingRun().slice(0, 5);
    await post(key, envelope(events));
    let [run] = await listRuns(ws);
    expect(run).toMatchObject({ state: "in-progress", investigationId: null });
    const id = (await buildRunInvestigation(ws, "run-1"))!;
    const rep = (await getInvestigation(ws, id))!.report!;
    expect(rep.outcome?.status).toBe("unknown");
    expect(rep.limitations.join(" ")).toContain("No run end event has been received yet");
    expect(rep.findings.find((f) => f.rule === "missing-result")).toBeUndefined();
    // Idle for over an hour: shown as "no end received".
    await (await db()).query("UPDATE ingest_runs SET last_received_at = now() - interval '2 hours'");
    [run] = await listRuns(ws);
    expect(run.state).toBe("no-end-received");
    // The end arrives: the same investigation is rebuilt.
    await post(key, envelope(failingRun().slice(5).map((e, i) => ({ ...e, seq: 5 + i }))));
    [run] = await listRuns(ws);
    expect(run.investigationId).toBe(id);
    expect((await getInvestigation(ws, id))!.report!.outcome?.status).toBe("failed");
  });

  it("builds are monotonic: an older version never replaces a newer report", async () => {
    await post(key, envelope(failingRun()));
    const [run] = await listRuns(ws);
    await (await db()).query("UPDATE ingest_runs SET built_version = 999");
    await (await db()).query("UPDATE investigations SET name = 'kept'");
    await buildRunInvestigation(ws, "run-1");
    expect((await getInvestigation(ws, run.investigationId!))!.name).toBe("kept");
  });

  it("reports what never arrived: sequence gaps and the SDK's own drop count", async () => {
    const events = failingRun().filter((e) => e.seq !== 3 && e.seq !== 4);
    events[events.length - 1] = { ...events[events.length - 1], dropped: 2 } as (typeof events)[number];
    await post(key, envelope(events, { delivery: { process_id: "proc-12345", sent_events: 6, dropped: { queue_full: 2 } } }));
    const [run] = await listRuns(ws);
    expect(run).toMatchObject({ missing: 2, droppedBySdk: 2 });
    const rep = (await getInvestigation(ws, run.investigationId!))!.report!;
    expect(rep.limitations.join(" ")).toContain("2 events never arrived (missing sequence numbers 3–4)");
    expect(rep.limitations.join(" ")).toContain("The SDK reported 2 events of this run dropped before delivery.");
    expect((await listKeys(ws))[0].lastDelivery).toMatchObject({ processId: "proc-12345", dropped: { queue_full: 2 }, sdk: "solace-python/0.1.0" });
  });
});

describe("association: agents, runs and workspaces", () => {
  it("the agent name a run reports is kept on its investigation, list and signals, labelled as an SDK run", async () => {
    await post(key, envelope(failingRun("run-assoc")));
    const [run] = await listRuns(ws);
    expect(run).toMatchObject({ runId: "run-assoc", agent: "builder", name: "fix tests" });
    const inv = (await getInvestigation(ws, run.investigationId!))!;
    expect(inv.agentName).toBe("builder");
    expect(inv.report!.conversation.agent).toBe("builder");
    expect((await listInvestigations(ws))[0].agentName).toBe("builder");
    expect((await listSignals(ws))[0].agentName).toBe("builder");
    expect(sourceLabel("builder", "sdk")).toBe("builder (Python SDK)");
    expect(sourceLabel(null, "sdk")).toBe("Python SDK");
    expect(sourceLabel(null, "openhands")).toBe("Removed agent");
  });

  it("the same run id and event ids in two workspaces stay two separate runs", async () => {
    const other = await newWorkspace();
    const otherKey = (await createKey(other, "other")).secret;
    const events = failingRun("shared-run-id");
    expect((await post(key, envelope(events))).body.accepted).toBe(8);
    const renamed = events.map((e) => ((e as Ev).type === "run.start" ? { ...e, name: "other workspace's run", agent: "other-agent" } : e));
    const res = await post(otherKey, envelope(renamed));
    expect(res.body).toMatchObject({ accepted: 8, duplicates: 0, rejected: [] }); // not conflicts: ids are per workspace
    const [a] = await listRuns(ws);
    const [b] = await listRuns(other);
    expect(a).toMatchObject({ runId: "shared-run-id", agent: "builder", events: 8 });
    expect(b).toMatchObject({ runId: "shared-run-id", agent: "other-agent", events: 8 });
    expect(a.investigationId).not.toBe(b.investigationId);
    expect(await getInvestigation(other, a.investigationId!)).toBeNull();
    expect((await getInvestigation(ws, a.investigationId!))!.name).toBe("fix tests");
  });
});

describe("quotas and retention (provisional limits, configurable)", () => {
  it("per-run and per-workspace event limits reject the excess with a code", async () => {
    process.env.SOLACE_INGEST_MAX_RUN_EVENTS = "5";
    const r = await post(key, envelope(failingRun()));
    expect([r.body.accepted, r.body.rejected.map((x) => x.code)]).toEqual([5, ["RUN_EVENT_LIMIT", "RUN_EVENT_LIMIT", "RUN_EVENT_LIMIT"]]);
    delete process.env.SOLACE_INGEST_MAX_RUN_EVENTS;
    process.env.SOLACE_INGEST_WORKSPACE_EVENTS = "10";
    const r2 = await post(key, envelope(failingRun("run-2")));
    expect([r2.body.accepted, r2.body.rejected[0].code]).toEqual([5, "WORKSPACE_EVENT_QUOTA"]);
    process.env.SOLACE_INGEST_WORKSPACE_EVENTS = "1000";
    process.env.SOLACE_INGEST_WORKSPACE_BYTES = "100";
    expect((await post(key, envelope(failingRun("run-3")))).body.rejected[0].code).toBe("WORKSPACE_STORAGE_QUOTA");
  });

  it("daily workspace quota and burst limit return 429 with Retry-After; the monthly cap pauses ingestion", async () => {
    process.env.SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS = "2";
    await post(key, envelope(failingRun("a")));
    await post(key, envelope(failingRun("b")));
    const q = await post(key, envelope(failingRun("c")));
    expect([q.status, q.body.error?.code]).toEqual([429, "QUOTA_EXCEEDED"]);
    expect(Number(q.headers.get("retry-after"))).toBeGreaterThan(0);
    delete process.env.SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS;
    process.env.SOLACE_INGEST_KEY_RPM = "1";
    resetThrottleForTests();
    await post(key, envelope(failingRun("d")));
    expect((await post(key, envelope(failingRun("e")))).body.error?.code).toBe("RATE_LIMITED");
    delete process.env.SOLACE_INGEST_KEY_RPM;
    process.env.SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS = "1";
    const p = await post(key, envelope(failingRun("f")));
    expect([p.status, p.body.error?.code]).toEqual([503, "INGEST_PAUSED"]);
  });

  it("the global storage ceiling pauses ingestion", async () => {
    process.env.SOLACE_INGEST_GLOBAL_EVENTS = "8";
    await post(key, envelope(failingRun("a")));
    resetIngestStateForTests(); // drop the cached count
    expect((await post(key, envelope(failingRun("b")))).body.error?.code).toBe("INGEST_PAUSED");
  });

  it("raw events past retention are deleted; the report stays", async () => {
    await post(key, envelope(failingRun()));
    const inv = (await listRuns(ws))[0].investigationId!;
    await (await db()).query("UPDATE ingest_events SET received_at = now() - interval '15 days'");
    await (await db()).query("UPDATE ingest_runs SET last_received_at = now() - interval '15 days'");
    resetIngestStateForTests();
    resetHousekeepingForTests(); // the first request already used this instance's 10-minute slot
    await post(key, envelope(failingRun("fresh"))); // housekeeping also runs after ingest requests
    const left = await (await db()).query<{ run_id: string }>("SELECT DISTINCT run_id FROM ingest_events");
    expect(left.map((r) => r.run_id)).toEqual(["fresh"]);
    expect((await getInvestigation(ws, inv))!.report).not.toBeNull();
  });

  it("deleting the workspace deletes its keys, runs, events and usage", async () => {
    await post(key, envelope(failingRun()));
    await (await db()).query("DELETE FROM workspaces WHERE id = $1", [ws]);
    for (const t of ["ingest_keys", "ingest_runs", "ingest_events", "ingest_usage"]) {
      const [{ n }] = await (await db()).query<{ n: string | number }>(`SELECT count(*) AS n FROM ${t}`);
      expect(Number(n), t).toBe(0);
    }
  });
});

describe("abuse limits before any key lookup", () => {
  beforeEach(() => {
    process.env.SOLACE_CLIENT_IP_HEADER = "x-real-ip";
  });
  const from = (ip: string) => ({ "x-real-ip": ip });
  const fakeKey = `solace_ik_${"A".repeat(43)}`;

  it("failed authentications are limited per client; past the limit keys are not looked up at all", async () => {
    process.env.SOLACE_INGEST_AUTH_FAILURES = "3";
    for (let i = 0; i < 3; i++) expect((await post(fakeKey, envelope(failingRun()), from("192.0.2.1"))).status).toBe(401);
    const spy = vi.spyOn(await import("./keys"), "authenticateKey");
    const blocked = await post(key, envelope(failingRun()), from("192.0.2.1")); // even a valid key
    expect(blocked.status).toBe(429);
    expect(blocked.body.error?.code).toBe("RATE_LIMITED");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect((await post(key, envelope(failingRun()), from("192.0.2.2"))).status).toBe(200); // other clients are unaffected
  });

  it("all requests are limited per client, valid key or not", async () => {
    process.env.SOLACE_INGEST_CLIENT_RPM = "2";
    expect((await post(null, envelope(failingRun()), from("192.0.2.3"))).status).toBe(401);
    expect((await post(key, envelope(failingRun()), from("192.0.2.3"))).status).toBe(200);
    expect((await post(key, envelope(failingRun("b")), from("192.0.2.3"))).body.error?.code).toBe("RATE_LIMITED");
  });

  it("when clients cannot be told apart they share one bucket with ten times the limit", async () => {
    delete process.env.SOLACE_CLIENT_IP_HEADER;
    process.env.SOLACE_INGEST_AUTH_FAILURES = "1";
    for (let i = 0; i < 10; i++) expect((await post(fakeKey, envelope(failingRun()))).status).toBe(401);
    expect((await post(fakeKey, envelope(failingRun()))).status).toBe(429);
  });
});

describe("payload safety", () => {
  it("a deeply nested body is refused with 400, never a server error", async () => {
    // Sent as raw text: a nested array 200,000 levels deep, inside the 512 KB body limit.
    const head = JSON.stringify({ ...envelope([]), events: ["X"] });
    const r = await post(key, head.replace('"X"', "[".repeat(200_000) + "]".repeat(200_000)));
    expect(r.status).toBe(400);
    expect(r.body.error?.code).toBe("INVALID_ENVELOPE");
    const nestedInEvent = await post(key, envelope([{ ...failingRun()[0], tags: { a: { b: { c: { d: { e: { f: { g: {} } } } } } } } }]));
    expect(nestedInEvent.status).toBe(400);
  });

  it("the contract's own shapes are well within the depth limit", async () => {
    const run = failingRun();
    (run[0] as Ev).tags = { env: "ci" };
    expect((await post(key, { ...envelope(run), delivery: { process_id: "p".repeat(8), sent_events: 3, dropped: { queue_full: 1 } } })).body.accepted).toBe(8);
  });
});

describe("server-side capture enforcement and redaction", () => {
  const stored = async (eventId: string) => (await (await db()).query<{ payload: Ev | string }>("SELECT payload FROM ingest_events WHERE event_id = $1", [eventId]))[0]?.payload;
  const parsed = (p: Ev | string | undefined) => (typeof p === "string" ? JSON.parse(p) : p) as Ev;

  it("content the envelope did not declare is removed before storage, and counted", async () => {
    const run = failingRun();
    Object.assign(run[1], { target: "/etc/secret.conf", input: "write it" });
    Object.assign(run[2], { output: "stack trace with data", error: { type: "PermissionError", message: "Permission denied: '/etc/secret.conf'" } });
    Object.assign(run[7], { error: { type: "MaxIterations", message: "customer 42 data" } });
    const r = await post(key, envelope(run));
    expect(r.body).toMatchObject({ accepted: 8, content_removed: 5 });
    const all = JSON.stringify(await (await db()).query("SELECT payload FROM ingest_events"));
    for (const leaked of ["secret.conf", "write it", "stack trace", "customer 42"]) expect(all).not.toContain(leaked);
    expect(parsed(await stored(run[2].event_id as string)).error).toEqual({ type: "PermissionError" });
    const rep = (await getInvestigation(ws, (await listRuns(ws))[0].investigationId!))!.report!;
    expect(JSON.stringify(rep)).not.toMatch(/secret\.conf|customer 42/);
    expect(rep.limitations.join(" ")).toContain("Content capture was off");
  });

  it("a message event without capture.messages declared is refused", async () => {
    const m = { event_id: eid(), run_id: "run-m", seq: 0, ts: at(1), type: "message", role: "assistant", text: "hello" };
    const r = await post(key, envelope([m]));
    expect(r.body.rejected).toEqual([expect.objectContaining({ code: "CONTENT_NOT_DECLARED", index: 0 })]);
    expect(await stored(m.event_id)).toBeUndefined();
  });

  it("declared content is redacted again on the server, and names always are", async () => {
    const run = failingRun();
    Object.assign(run[0], { name: "deploy with token=abc123", tags: { note: "Bearer abcdefghijklmnop" } });
    Object.assign(run[1], { target: "curl -H 'Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz'", input: '{"password": "hunter2"}' });
    Object.assign(run[2], { error: { type: "PermissionError", message: "postgres://app:s3cret@db/x refused" } });
    const all = { inputs: true, outputs: true, errors: true, messages: true };
    expect((await post(key, envelope(run, { capture: all }))).body.accepted).toBe(8);
    const dump = JSON.stringify(await (await db()).query("SELECT payload FROM ingest_events"));
    for (const secret of ["abc123", "abcdefghijklmnop", "sk-ant-api03", "hunter2", "s3cret"]) expect(dump).not.toContain(secret);
    expect(parsed(await stored(run[1].event_id as string)).input).toBe('{"password": "[REDACTED]"}');
    const [r] = await listRuns(ws);
    expect(r.name).toBe("deploy with token=[REDACTED]");
  });

  it("a run's recorded capture is what any of its batches declared, so the report never claims content was off when it was not", async () => {
    const run = failingRun();
    await post(key, envelope(run.slice(0, 4)));
    await post(key, envelope(run.slice(4), { capture: { inputs: false, outputs: false, errors: true, messages: false } }));
    const rep = (await getInvestigation(ws, (await listRuns(ws))[0].investigationId!))!.report!;
    expect(rep.limitations.join(" ")).toContain("Not captured: inputs, outputs, messages");
    expect(rep.limitations.join(" ")).not.toContain("Content capture was off");
  });
});

describe("investigation upserts stay inside their workspace", () => {
  it("a run pointing at another workspace's investigation id never overwrites it", async () => {
    const other = await newWorkspace();
    // Another workspace's SDK report for a run with the same run id: only the workspace differs.
    await (await db()).query("INSERT INTO investigations (id, workspace_id, source, source_ref, name, status) VALUES ('inv_foreign', $1, 'sdk', 'run-1', 'Not yours', 'completed')", [other]);
    await post(key, envelope(failingRun().slice(0, 7)));
    await (await db()).query("UPDATE ingest_runs SET investigation_id = 'inv_foreign' WHERE workspace_id = $1", [ws]);
    await post(key, envelope([failingRun()[7]].map((e) => ({ ...e, seq: 7 }))));
    const [foreign] = await (await db()).query<{ name: string; workspace_id: string; report: unknown }>("SELECT name, workspace_id, report FROM investigations WHERE id = 'inv_foreign'");
    expect(foreign).toEqual({ name: "Not yours", workspace_id: other, report: null });
  });
});

describe("retention, independent of ingest traffic", () => {
  it("SDK reports are deleted after the report retention period with their remaining raw data; OpenHands investigations are not", async () => {
    await post(key, envelope(failingRun()));
    const inv = (await listRuns(ws))[0].investigationId!;
    const d = await db();
    await d.query("INSERT INTO investigations (id, workspace_id, source_ref, name, status, created_at) VALUES ('inv_oh', $1, 'conv', 'OpenHands', 'completed', now() - interval '90 days')", [ws]);
    await d.query("UPDATE investigations SET created_at = now() - interval '31 days' WHERE id = $1", [inv]);
    // Hidden at once, before any deletion has run.
    expect(await getInvestigation(ws, inv)).toBeNull();
    expect(await getInvestigation(ws, "inv_oh")).not.toBeNull();
    const out = await runHousekeeping();
    expect(out.reports).toBe(1);
    expect(await d.query("SELECT id FROM investigations ORDER BY id")).toEqual([{ id: "inv_oh" }]);
    expect(await d.query("SELECT 1 FROM ingest_events")).toEqual([]);
    expect(await d.query("SELECT 1 FROM ingest_runs")).toEqual([]);
  });

  it("the report retention period is configurable", async () => {
    process.env.SOLACE_SDK_REPORT_RETENTION_DAYS = "3";
    await post(key, envelope(failingRun()));
    const inv = (await listRuns(ws))[0].investigationId!;
    await (await db()).query("UPDATE investigations SET created_at = now() - interval '4 days' WHERE id = $1", [inv]);
    expect(await getInvestigation(ws, inv)).toBeNull();
    expect((await runHousekeeping()).reports).toBe(1);
  });

  it("raw events past retention and expired workspaces are deleted by housekeeping alone", async () => {
    await post(key, envelope(failingRun()));
    const d = await db();
    await d.query("UPDATE ingest_events SET received_at = now() - interval '8 days'");
    await d.query("UPDATE ingest_runs SET last_received_at = now() - interval '8 days'");
    const gone = await newWorkspace();
    await d.query("UPDATE workspaces SET expires_at = now() - interval '1 hour' WHERE id = $1", [gone]);
    const out = await runHousekeeping();
    expect(out).toMatchObject({ events: 8, runs: 1, workspaces: 1 });
    expect(await d.query("SELECT id FROM workspaces WHERE id = $1", [gone])).toEqual([]);
  });

  it("deletes in bounded batches until done", async () => {
    const d = await db();
    await d.query(
      "INSERT INTO ingest_events (workspace_id, event_id, run_id, seq, ts, type, payload, payload_hash, bytes, received_at) SELECT $1, 'e' || g, 'r', g, now(), 'error', '{}'::jsonb, 'h', 2, now() - interval '30 days' FROM generate_series(1, 4500) g",
      [ws],
    );
    expect((await runHousekeeping()).events).toBe(4500);
  });
});
