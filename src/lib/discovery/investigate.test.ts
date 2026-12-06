import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps } from "./investigate";
import type { AgentCase } from "./model";

/**
 * Replays source responses recorded from live public data (investigate.live.test.ts with
 * SOLACE_RECORD=1: Robinhood Chain mainnet, the ERC-8004 registry and Nomad AI's public feed), so the
 * investigation logic is tested on real evidence, deterministically and offline.
 */
const { investigateIdentifier, investigateFile } = await import("./investigate");
const rec = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "live-recording.json"), "utf8")) as { calls: Record<string, { ok?: unknown; error?: { name: string; code: string | null; message: string } }> };

function replay(overrides: Partial<Deps> = {}): Deps {
  const r = <A extends unknown[]>(name: string) => async (...a: A) => {
    const key = `${name}:${JSON.stringify(a.filter((x) => typeof x !== "string" || !/^\d{4}-\d\d-\d\dT/.test(x)))}`;
    const hit = rec.calls[key];
    if (!hit) throw new Error(`not recorded: ${key}`);
    if (hit.error) throw Object.assign(new Error(hit.error.message), { name: hit.error.name, code: hit.error.code });
    return hit.ok as never;
  };
  return { walletEvidence: r("walletEvidence"), txEvidence: r("txEvidence"), resolveErc8004: r("resolveErc8004"), identityHistory: r("identityHistory"), readFeed: r("readFeed"), workspaceRuns: async () => [], ...overrides };
}
const NOW = "2026-12-05T23:45:00.000Z";
const run = (q: string, deps = replay()) => investigateIdentifier(q, { workspaceId: null, deps, now: NOW });
const edge = (c: AgentCase, kind: string) => c.edges.filter((e) => e.kind === kind);

describe("public agent from the directory (Nomad AI, real data)", () => {
  it("links claims with citations, verifies what the chain can verify, and keeps names apart", async () => {
    const c = await run("nomad:nomad-ai");
    // Wallet links are the operator's claims: inferred, cited, never verified.
    for (const e of edge(c, "controls")) {
      expect(e.provenance.basis).toBe("inferred");
      expect(e.provenance.ref).toBe("https://www.thenomad.website/docs/nomad-ai");
    }
    // The identity's ownership is read from the registry: verified.
    const owned = edge(c, "owned-by")[0];
    expect(owned.provenance.basis).toBe("verified");
    expect(owned.to).toBe("wallet:mainnet:0x60cf07b939abc4844c9b22ea63c6aae426a06de7");
    expect(c.findings.find((f) => /agree on-chain/.test(f.title))).toMatchObject({ basis: "derived" });
    // The registration file says "Oak agent"; it is not merged with or renamed to "Nomad AI".
    expect(c.limitations.join(" ")).toMatch(/names the agent "Oak agent".*does not use names to decide identity/);
    expect(c.nodes.filter((n) => n.kind === "agent").map((n) => n.label)).toEqual(["Nomad AI"]);
    // The identity's registration transaction, from the registry's events.
    expect(edge(c, "recorded-in")).toHaveLength(1);
    // The feed is the agent's own account.
    const feed = c.executions.find((e) => e.source === "public-feed")!;
    expect(feed.report.timeline.every((s) => s.type === "message" && s.role === "agent (self-reported)")).toBe(true);
    expect(feed.report.findings).toHaveLength(0);
    expect(c.sources.map((s) => `${s.connector}:${s.status}`)).toEqual(["directory:ok", "erc8004:ok", "erc8004:ok", "robinhood-chain:empty", "robinhood-chain:empty", "public-feed:ok"]);
  });

  it("an identity owned by a wallet the operator does not list is flagged, not linked as verified", async () => {
    const deps = replay();
    const real = deps.resolveErc8004;
    deps.resolveErc8004 = async (...a) => {
      const r = await real(...a);
      return r.ok ? { ...r, owner: "0x1111111111111111111111111111111111111111" } : r;
    };
    deps.walletEvidence = async () => { throw new Error("not needed"); };
    const c = await run("nomad:nomad-ai", deps);
    expect(c.findings.find((f) => /does not list/.test(f.title))).toMatchObject({ severity: "medium" });
  });

  it("a source that fails is reported and the investigation continues", async () => {
    const c = await run("nomad:nomad-ai", replay({ readFeed: async () => ({ ok: false, detail: "The feed could not be reached." }), walletEvidence: async () => { throw Object.assign(new Error("Could not reach Robinhood Chain RPC."), { code: "UPSTREAM_ERROR" }); } }));
    expect(c.sources.find((s) => s.connector === "public-feed")).toMatchObject({ status: "unavailable" });
    expect(c.sources.filter((s) => s.connector === "robinhood-chain").every((s) => s.status === "error")).toBe(true);
    expect(c.executions.map((e) => e.source)).toEqual(["robinhood-chain"]); // the identity's own transactions still came back
  });
});

describe("identifiers on the chain (real data)", () => {
  it("a wallet the directory knows: the claim is shown as inferred, the scan as observed", async () => {
    const c = await run("0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a");
    expect(edge(c, "controls")[0].provenance).toMatchObject({ basis: "inferred", confidence: "medium" });
    expect(c.findings.find((f) => /not visible/.test(f.title))?.detail).toMatch(/nonce is 8/);
  });

  it("with an explorer index: indexed history replaces the scan-gap finding, labelled as a third-party listing", async () => {
    const deps = replay();
    const real = deps.walletEvidence;
    deps.walletEvidence = async (...a) => {
      const ev = await real(...a);
      return { ...ev, index: { available: true, source: "explorer.example", listed: 8, sentListed: 8, more: false, reason: null } };
    };
    const c = await run("0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", deps);
    expect(c.findings.find((f) => /not visible/.test(f.title))).toBeUndefined();
    expect(c.sources.find((s) => /Explorer transaction index/.test(s.label))).toMatchObject({ status: "ok", records: 8 });
  });

  it("an explorer that refuses (bot protection) is reported and the scan still runs", async () => {
    const deps = replay();
    const real = deps.walletEvidence;
    deps.walletEvidence = async (...a) => ({ ...(await real(...a)), index: { available: false, source: "robinhoodchain.blockscout.com", listed: 0, sentListed: 0, more: false, reason: "Explorer API refused the request from this server (HTTP 403, likely bot protection)." } });
    const c = await run("0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", deps);
    expect(c.sources.find((s) => /Explorer transaction index/.test(s.label))).toMatchObject({ status: "error" });
    expect(c.findings.find((f) => /not visible/.test(f.title))?.detail).toMatch(/nonce is 8/);
  });

  it("a reverted transaction is an observed failure, reported once", async () => {
    const c = await run("0x026507179d0d5dbddf89ffe9693683e7247fc22982ef01a14337881cbdd543ac");
    expect(c.findings.filter((f) => /reverted/.test(f.title))).toHaveLength(1);
    expect(c.findings[0]).toMatchObject({ basis: "verified", confidence: "high" });
    expect(c.executions[0].report.stats).toMatchObject({ toolCalls: 1, failures: 1 });
  });

  it("an identity that does not exist, and an unsupported chain", async () => {
    const c = await run("erc8004:999999999");
    expect(c.sources[0]).toMatchObject({ connector: "erc8004", status: "empty" });
    expect(c.executions).toHaveLength(0);
    const other = await run("eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432:5");
    expect(other.sources[0]).toMatchObject({ status: "skipped" });
    expect(other.sources[0].detail).toMatch(/not supported yet/);
  });
});

describe("workspace references and files", () => {
  it("a run id is looked up only in the caller's own workspace", async () => {
    const seen: string[] = [];
    const deps = replay({ workspaceRuns: async (ws) => (seen.push(ws), []) });
    const none = await investigateIdentifier("run_abc", { workspaceId: null, deps, now: NOW });
    expect(seen).toEqual([]);
    expect(none.sources[0].detail).toMatch(/no workspace/);
    await investigateIdentifier("run_abc", { workspaceId: "ws_mine", deps, now: NOW });
    expect(seen).toEqual(["ws_mine"]);
  });

  it("an uploaded trace becomes a case with agents, handoffs and tools in the graph", () => {
    const text = readFileSync(join(__dirname, "..", "agents", "__imports__", "openai-agents.trace.json"), "utf8");
    const c = investigateFile("support.json", text, NOW);
    expect(c.subject.kind).toBe("file");
    expect(c.nodes.filter((n) => n.kind === "agent").map((n) => n.label).sort()).toEqual(["Billing agent", "Triage agent"]);
    expect(edge(c, "handed-off-to")).toHaveLength(1);
    expect(c.nodes.filter((n) => n.kind === "tool").map((n) => `${n.label}:${n.attrs.failed}/${n.attrs.calls}`).sort()).toEqual(["issue_refund:2/2", "lookup_invoice:1/2"]);
    expect(c.findings.length).toBeGreaterThan(0);
    expect(c.limitations.join(" ")).toMatch(/file itself is not kept/);
  });
});
