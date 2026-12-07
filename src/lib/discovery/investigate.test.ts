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
type Recording = { calls: Record<string, { ok?: unknown; error?: { name: string; code: string | null; message: string } }> };
const load = (f: string) => JSON.parse(readFileSync(join(__dirname, "__fixtures__", f), "utf8")) as Recording;
const rec: Recording = { calls: { ...load("live-recording.json").calls, ...load("nomad-recording.json").calls } };

function replay(overrides: Partial<Deps> = {}): Deps {
  const r = <A extends unknown[]>(name: string) => async (...a: A) => {
    const key = `${name}:${JSON.stringify(a.filter((x) => typeof x !== "string" || !/^\d{4}-\d\d-\d\dT/.test(x)))}`;
    const hit = rec.calls[key];
    if (!hit) throw new Error(`not recorded: ${key}`);
    if (hit.error) throw Object.assign(new Error(hit.error.message), { name: hit.error.name, code: hit.error.code });
    return hit.ok as never;
  };
  return { walletEvidence: r("walletEvidence"), txEvidence: r("txEvidence"), resolveErc8004: r("resolveErc8004"), identityHistory: r("identityHistory"), readFeed: r("readFeed"), nomadAgent: r("nomadAgent"), nomadAccount: r("nomadAccount"), workspaceRuns: async () => [], ...overrides };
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

describe("Nomad agents (experimental, real Robinhood Chain data)", () => {
  const NOMAD_LIMIT = /run records .* are private to the agent's creator and are not read/;

  it("an agent token: creator verified, wallet inferred with its evidence, operations are not runs", async () => {
    const c = await run("nomad:agent:5");
    expect(c.subject.label).toBe("Buffet Wake (Nomad agent #5)");
    // Token ownership and the creator account's owner come from chain records: verified.
    for (const e of edge(c, "owned-by")) expect(e.provenance.basis).toBe("verified");
    expect(edge(c, "has-identity")[0].provenance.basis).toBe("verified");
    expect(edge(c, "recorded-in")).toHaveLength(1);
    // The token ↔ wallet link is not on-chain: inferred, with confidence and the timing it rests on.
    const controls = edge(c, "controls");
    expect(controls).toHaveLength(1);
    expect(controls[0].provenance).toMatchObject({ basis: "inferred", confidence: "high" });
    expect(controls[0].provenance.note).toMatch(/Inferred, not recorded on-chain: .* seconds later/);
    expect(controls[0].to).toBe("wallet:mainnet:0x58f20e439eb56dda2867c95677cf35338e8fec11");
    // One execution record of decoded operations; each step names who signed it.
    const ex = c.executions.filter((e) => e.source === "nomad-onchain");
    expect(ex).toHaveLength(1);
    const steps = ex[0].report.timeline.filter((s) => s.type === "tool");
    expect(steps).toHaveLength(15);
    expect(steps.every((s) => s.type === "tool" && s.status === "succeeded")).toBe(true);
    expect(ex[0].report.limitations.join(" ")).toMatch(/Steps are operations, not runs/);
    // The key is derived from the nonce; that the session key is Nomad's runner is only inferred, and says so.
    const keys = c.findings.find((f) => /signed with a session key/.test(f.title))!;
    expect(keys).toMatchObject({ basis: "derived", title: expect.stringMatching(/^14 of the 15/) });
    expect(keys.title).not.toMatch(/runner/);
    expect(keys.detail).toMatch(/inferred to be the runner's; the chain does not record who holds the key/);
    expect(steps.find((s) => s.type === "tool" && s.actor !== "the account's owner key")).toMatchObject({ actor: expect.stringMatching(/^a session key \(Nomad's runner, inferred from Nomad's wallet code/) });
    expect(c.limitations.join(" ")).toMatch(NOMAD_LIMIT);
    expect(c.limitations.join(" ")).toMatch(/decided not to trade leaves no on-chain record/);
    expect(c.sources.map((s) => `${s.connector}:${s.status}`)).toEqual(["nomad-onchain:ok", "nomad-onchain:ok", "nomad-onchain:ok"]);
  });

  it("an uploaded or walletless token is shown without inventing a wallet", async () => {
    const c = await run("nomad:agent:1");
    expect(edge(c, "controls")).toHaveLength(0);
    expect(c.executions).toHaveLength(0);
    expect(c.limitations.join(" ")).toMatch(/Nomad agent #1: The owner has no deployed agent wallet/);
  });

  it("a token that does not exist is reported empty, not as an error", async () => {
    const c = await run("nomad:agent:999");
    expect(c.sources).toEqual([expect.objectContaining({ connector: "nomad-onchain", status: "empty" })]);
    expect(c.nodes).toHaveLength(0);
  });

  it("an agent wallet address is recognised as a Nomad account, with its token linked by inference", async () => {
    const c = await run("0xc3f45c63e97429bda97daddcc38269a26476a055");
    expect(c.sources.find((s) => s.label === "Nomad account check")).toMatchObject({ status: "ok", detail: expect.stringMatching(/Nomad agent wallet; its owner at deployment was 0x90f8960e/) });
    expect(edge(c, "controls")).toEqual([expect.objectContaining({ from: "agent:nomad:3", provenance: expect.objectContaining({ basis: "inferred" }) })]);
    const steps = c.executions.find((e) => e.source === "nomad-onchain")!.report.timeline;
    expect(steps.map((s) => (s.type === "tool" ? s.tool : null))).toEqual(["transfer", "approval", "trade"]);
    // The zero approval that installs the runner's key moves nothing, and says so.
    expect(steps[1].type === "tool" && steps[1].input).toMatch(/allowance for Stoa's router to zero \(moves no tokens\)/);
    // A smart account sends no transactions itself; the generic "not visible" finding is reworded.
    expect(c.findings.some((f) => /are not visible in the scanned range/.test(f.title))).toBe(false);
    expect(c.findings.find((f) => /ERC-4337 smart account/.test(f.title))).toBeDefined();
  });

  it("a creator's main account: its mints are listed, only the newest operations are decoded, and a payout elsewhere is flagged", async () => {
    const c = await run("0x145ddee0c5a581a960f818a59d9a45d5d6067a5f");
    expect(c.sources.find((s) => s.label === "Nomad account check")!.detail).toMatch(/main account.* minted 10 agent tokens/);
    expect(c.sources.find((s) => /paymaster/.test(s.label))!.detail).toMatch(/^54 operations .* the newest 25 decoded/);
    expect(c.limitations.join(" ")).toMatch(/29 older operations of 0x145d…7a5f were counted but not decoded/);
    // A main account is not an agent: no token is linked to it as its wallet.
    expect(edge(c, "controls")).toHaveLength(0);
    // NOMAD → USDG paid to the treasury from the creator's own account: low severity, not an agent action.
    const payout = c.findings.find((f) => /paid out to Nomad's treasury/.test(f.title))!;
    expect(payout).toMatchObject({ severity: "low", basis: "verified" });
    expect(payout.detail).toMatch(/inferred from Nomad's code, not stated on-chain/);
  });

  it("a failed swap is reported once as failed, never as a receipt mismatch or a payout", async () => {
    const base = replay();
    const deps = replay({
      nomadAccount: async (n, a) => {
        const ev = structuredClone(await base.nomadAccount(n, a));
        const op = ev.ops!.ops.find((o) => o.calls.some((c) => c.swap))!;
        // What the decoder produces for a reverted swap: success false, and no transfers in the receipt.
        op.success = false;
        op.moves = [];
        const sw = op.calls.find((c) => c.swap)!.swap!;
        Object.assign(sw, { paid: "0", received: "0", consistent: false, recipient: "0x00000000000000000000000000000000000000ee", recipientIsAccount: false });
        return ev;
      },
    });
    const c = await run("0xc3f45c63e97429bda97daddcc38269a26476a055", deps);
    expect(c.findings.filter((f) => /failed$/.test(f.title))).toHaveLength(1);
    expect(c.findings.some((f) => /reconciled|does not match|paid out to/.test(f.title))).toBe(false);
    const step = c.executions.find((e) => e.source === "nomad-onchain")!.report.timeline.find((s) => s.type === "tool" && s.tool === "trade")!;
    expect(step.type === "tool" && step.status).toBe("failed");
    expect(step.type === "tool" && step.input).toMatch(/attempt to swap .* \(undone\)/);
    expect(step.type === "tool" && step.input).not.toMatch(/ for 0 /);
  });

  it("when the operations cannot be read, the token and wallet evidence stays and the gap is stated", async () => {
    const base = replay();
    const deps = replay({
      nomadAgent: async (n, id) => {
        const ev = await base.nomadAgent(n, id);
        return ev.ok ? { ...ev, ops: null, opsError: "Robinhood Chain RPC rate limit reached. Retry shortly.", tokens: {} } : ev;
      },
    });
    const c = await run("nomad:agent:5", deps);
    expect(edge(c, "controls")).toHaveLength(1);
    expect(c.executions).toHaveLength(0);
    expect(c.sources.find((s) => /paymaster/.test(s.label))).toMatchObject({ status: "error", detail: expect.stringMatching(/rate limit/) });
    expect(c.limitations.join(" ")).toMatch(/could not be read .* not a sign that the account was inactive/);
    expect(c.summary).not.toMatch(/reconstructed 1 execution/);
  });

  it("a non-owner key on a main account is not called Nomad's runner", async () => {
    const base = replay();
    const deps = replay({
      nomadAccount: async (n, a) => {
        const ev = structuredClone(await base.nomadAccount(n, a));
        Object.assign(ev.ops!.ops[ev.ops!.ops.length - 1], { signer: "session-key", entityId: 3 });
        return ev;
      },
    });
    const c = await run("0x145ddee0c5a581a960f818a59d9a45d5d6067a5f", deps);
    const steps = c.executions.find((e) => e.source === "nomad-onchain")!.report.timeline;
    const last = steps.filter((s) => s.type === "tool").at(-1)!;
    expect(last.type === "tool" && last.actor).toBe("a non-owner validation, entity 3");
    expect(last.type === "tool" && last.input).not.toMatch(/runner/);
  });

  it("does not touch other investigations: an EOA never triggers a Nomad lookup", async () => {
    let calls = 0;
    const deps = replay({ nomadAccount: async () => (calls++, { account: null, linkedMint: null, linkNote: null, mintedByAccount: [], ops: null, opsError: null, blockTimes: {}, tokens: {}, scan: { fromBlock: 0, toBlock: 0, logQueries: 0 } }) });
    await run("0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", deps);
    await run("nomad:nomad-ai", deps);
    expect(calls).toBe(0);
  });
});
