import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDbForTests, db } from "@/lib/db";
import { createUser } from "@/lib/auth/users";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "@/lib/agents/fixtures";
import { validBaseUrl } from "@/lib/agents/openhands";
import {
  addAgent, getInvestigation, investigateConversation, listActivity, listAgents, listInvestigations, listSignals, onboardingStep, overviewMetrics, setOnboardingStep, verifyAgent, agentConversations, removeAgent, agentStats,
} from "./service";

const ENV = { ...process.env };
const BASE = "https://oh.test";
let acceptHeader: "x-access-token" | "bearer" | "none" = "x-access-token";
let down = false;
let calls: string[] = [];

beforeEach(async () => {
  process.env.SOLACE_DB = "memory";
  await resetDbForTests();
  acceptHeader = "x-access-token";
  down = false;
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push(`${url.pathname}${url.search}`);
    if (down) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const h = new Headers(init?.headers);
    const authed = (acceptHeader === "x-access-token" && h.get("x-access-token") === "good-key") || (acceptHeader === "bearer" && h.get("authorization") === "Bearer good-key");
    if (!authed) return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });
    if (url.pathname === "/api/v1/users/me") return Response.json({ email: "dev@example.com", org_name: "Example" });
    if (url.pathname === "/api/v1/app-conversations/search") return Response.json({ items: [SAMPLE_CONVERSATION], next_page_id: null });
    if (url.pathname === "/api/v1/app-conversations") return Response.json([SAMPLE_CONVERSATION]);
    if (url.pathname === `/api/v1/conversation/${SAMPLE_CONVERSATION.id}/events/search`) {
      // Two pages, to exercise paging.
      const page = url.searchParams.get("page_id");
      return Response.json(page ? { items: SAMPLE_EVENTS.slice(7), next_page_id: null } : { items: SAMPLE_EVENTS.slice(0, 7), next_page_id: "p2" });
    }
    return new Response("not found", { status: 404 });
  });
});
afterEach(() => {
  process.env = { ...ENV };
  vi.unstubAllGlobals();
});

describe("OpenHands connections", () => {
  it("only OpenHands Cloud over https (local http only when explicitly allowed), without credentials in the URL", () => {
    expect(validBaseUrl("https://app.all-hands.dev/")).toBe("https://app.all-hands.dev");
    expect(validBaseUrl("http://evil.example")).toBeNull();
    expect(validBaseUrl("https://user:pw@app.all-hands.dev")).toBeNull();
    expect(validBaseUrl("https://internal.example")).toBeNull();
    expect(validBaseUrl("https://app.all-hands.dev:8443")).toBeNull();
    vi.stubEnv("SOLACE_ALLOW_LOCAL_AGENT_URL", "");
    expect(validBaseUrl("http://127.0.0.1:8545")).toBeNull();
    vi.stubEnv("SOLACE_ALLOW_LOCAL_AGENT_URL", "1");
    expect(validBaseUrl("http://127.0.0.1:8545")).toBe("http://127.0.0.1:8545");
    vi.unstubAllEnvs();
  });

  it("stores the key encrypted, starts pending, and becomes connected only after a real check", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "My OpenHands", baseUrl: BASE, apiKey: "good-key" });
    expect(a.status).toBe("pending");
    const [row] = await (await db()).query<{ secret_enc: string }>("SELECT secret_enc FROM agents WHERE id = $1", [a.id]);
    expect(row.secret_enc).not.toContain("good-key");
    const v = await verifyAgent(u.id, a.id);
    expect(v.problem).toBeNull();
    expect(v.agent).toMatchObject({ status: "connected", account: "dev@example.com" });
    expect(calls).toEqual(["/api/v1/users/me"]);
  });

  it("falls back to the Bearer header the docs' guide shows, and remembers it", async () => {
    acceptHeader = "bearer";
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "good-key" });
    expect((await verifyAgent(u.id, a.id)).agent.status).toBe("connected");
    await agentConversations(u.id, a.id);
    expect(calls).toEqual(["/api/v1/users/me", "/api/v1/users/me", "/api/v1/app-conversations/search?limit=20"]);
  });

  it("a wrong key is a failed connection with troubleshooting, never shown as connected", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "bad-key" });
    const v = await verifyAgent(u.id, a.id);
    expect(v.agent.status).toBe("failed");
    expect(v.problem).toMatchObject({ kind: "invalid-key", detail: "OpenHands rejected the API key (HTTP 401)." });
    expect(v.problem!.steps[0]).toMatch(/Settings > API Keys/);
    await expect(agentConversations(u.id, a.id)).rejects.toThrow(/not connected/);
    // The failure and its troubleshooting survive a reload (stored with the agent).
    expect((await listAgents(u.id))[0].problem).toMatchObject({ kind: "invalid-key" });
  });

  it("an unreachable server is reported as such", async () => {
    down = true;
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "good-key" });
    expect((await verifyAgent(u.id, a.id)).problem?.kind).toBe("unreachable");
  });
});

describe("investigations from real agent events", () => {
  it("fetches all pages of events, reconstructs, stores, and feeds metrics, signals and activity", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "good-key" });
    await verifyAgent(u.id, a.id);
    const id = await investigateConversation(u.id, a.id, SAMPLE_CONVERSATION.id);
    const inv = await getInvestigation(u.id, id);
    expect(inv).toMatchObject({ status: "completed", name: "Fix failing config writer", eventsCount: 14, findingsCount: 5, maxSeverity: "high", agentName: "OH" });
    expect(calls.filter((c) => c.includes("/events/search"))).toHaveLength(2);
    expect(await overviewMetrics(u.id)).toEqual({ agentsObserved: 1, investigations: 1, eventsReconstructed: 14, flaggedExecutions: 1 });
    expect((await agentStats(u.id)).get(a.id)).toMatchObject({ executions: 1, failures: inv!.report!.stats.failures, anomalies: 5 });
    const signals = await listSignals(u.id);
    expect(signals[0]).toMatchObject({ investigationId: id, finding: { severity: "high", rule: "execution-error" } });
    expect((await listActivity(u.id)).map((x) => x.kind)).toEqual(["investigation-created", "agent-verified", "agent-connected"]);
  });

  it("a failed fetch is stored as a failed investigation with the reason, not as an empty success", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "good-key" });
    await verifyAgent(u.id, a.id);
    down = true;
    const id = await investigateConversation(u.id, a.id, SAMPLE_CONVERSATION.id);
    expect(await getInvestigation(u.id, id)).toMatchObject({ status: "failed", report: null, error: expect.stringMatching(/Could not reach/) });
    expect((await overviewMetrics(u.id)).investigations).toBe(0);
  });

  it("each user sees only their own agents and investigations", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    const other = await createUser("o@example.com", "a long password", null);
    const a = await addAgent(u.id, { name: "OH", baseUrl: BASE, apiKey: "good-key" });
    await verifyAgent(u.id, a.id);
    const id = await investigateConversation(u.id, a.id, SAMPLE_CONVERSATION.id);
    expect(await listAgents(other.id)).toEqual([]);
    expect(await listInvestigations(other.id)).toEqual([]);
    expect(await getInvestigation(other.id, id)).toBeNull();
    await expect(investigateConversation(other.id, a.id, SAMPLE_CONVERSATION.id)).rejects.toThrow(/not connected/);
    await removeAgent(other.id, a.id); // no effect on someone else's agent
    expect(await listAgents(u.id)).toHaveLength(1);
  });
});

describe("onboarding progress", () => {
  it("starts at welcome and resumes where the user left off", async () => {
    const u = await createUser("u@example.com", "a long password", null);
    expect(await onboardingStep(u.id)).toBe("welcome");
    await setOnboardingStep(u.id, "verify");
    expect(await onboardingStep(u.id)).toBe("verify");
  });
});
