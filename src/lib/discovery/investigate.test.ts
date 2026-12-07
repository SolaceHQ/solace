import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("with the Nomad connector off (SOLACE_NOMAD_ENABLED unset: the default)", () => {
  beforeEach(() => vi.stubEnv("SOLACE_NOMAD_ENABLED", undefined));
  afterEach(() => vi.unstubAllEnvs());
  const golden = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "investigate-734f55f.json"), "utf8")) as { cases: Record<string, unknown> };
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v);
  const forbidden = () => { throw new Error("a Nomad lookup was made with the connector off"); };

  it("every recorded subject, Nomad's own included, gives exactly the case commit 734f55f gave, with no Nomad lookup", async () => {
    expect(Object.keys(golden.cases)).toHaveLength(14);
    for (const [q, want] of Object.entries(golden.cases)) {
      const c = await run(q, replay({ nomadAgent: forbidden, nomadAccount: forbidden }));
      expect(sorted(JSON.parse(JSON.stringify(c))), q).toStrictEqual(want);
    }
  });

  it("a Nomad agent wallet (a contract) is investigated as a plain wallet: no Nomad source, node, finding or execution", async () => {
    for (const q of ["0xc3f45c63e97429bda97daddcc38269a26476a055", "0x145ddee0c5a581a960f818a59d9a45d5d6067a5f"]) {
      const c = await run(q, replay({ nomadAgent: forbidden, nomadAccount: forbidden }));
      expect(c.nodes.find((n) => n.kind === "wallet")?.attrs.kind).toBe("contract");
      const text = JSON.stringify(c);
      expect(text).not.toMatch(/nomad-onchain|Nomad agent|nomadRole|main account|agent wallet|session key/);
      expect(c.sources.map((s) => s.connector)).not.toContain("nomad-onchain");
    }
  });

  it("nomad:agent:<id> is a workspace reference, as before: nothing is fetched for it", async () => {
    const c = await run("nomad:agent:5", replay({ nomadAgent: forbidden, nomadAccount: forbidden }));
    expect(c.subject).toMatchObject({ kind: "workspace-ref", label: "nomad:agent:5" });
    expect(c.sources.map((s) => `${s.connector}:${s.status}`)).toEqual(["workspace:empty"]);
  });
});

describe("Nomad agents (experimental, real Robinhood Chain data)", () => {
  beforeEach(() => vi.stubEnv("SOLACE_NOMAD_ENABLED", "1"));
  afterEach(() => vi.unstubAllEnvs());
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

  it("unread log ranges keep the evidence that was read, make counts lower bounds and are listed as gaps", async () => {
    const base = replay();
    const gap = { fromBlock: 126_000_000, toBlock: 126_049_999, reason: "the RPC timed out, also on the smallest range Solace retries (50,000 blocks)" };
    const deps = replay({
      nomadAgent: async (n, id) => {
        const ev = structuredClone(await base.nomadAgent(n, id));
        if (!ev.ok) return ev;
        ev.ops!.gaps = [gap];
        ev.scan = { ...ev.scan, splits: 9, gaps: [{ ...gap, what: `the operations of ${ev.wallet!.account.address} paid by Nomad's paymaster` }] };
        return ev;
      },
    });
    const c = await run("nomad:agent:5", deps);
    // What was read is all still there.
    expect(edge(c, "controls")).toHaveLength(1);
    expect(c.executions[0].report.timeline.filter((s) => s.type === "tool")).toHaveLength(15);
    const ops = c.sources.find((s) => /paymaster/.test(s.label))!;
    expect(ops).toMatchObject({ status: "ok", detail: expect.stringMatching(/^At least 15 operations .* Part of the history could not be read \(blocks 126,000,000–126,049,999\), so there may be more\./) });
    expect(c.sources.find((s) => s.label === "Nomad account factory")!.detail).toMatch(/9 ranges were retried in smaller parts .* Some ranges could not be read/);
    expect(c.limitations.join(" ")).toMatch(/Nomad: the operations of 0x58f2\w+ paid by Nomad's paymaster could not be read in blocks 126,000,000–126,049,999 \(the RPC timed out, also on the smallest range .*\)\. .* not evidence that nothing happened/);
  });

  it("with part of the history unread and nothing found, no absence is claimed", async () => {
    const base = replay();
    const deps = replay({
      nomadAccount: async (n, a) => {
        const ev = structuredClone(await base.nomadAccount(n, a));
        ev.ops = { ops: [], total: 0, failed: [], gaps: [{ fromBlock: 121_600_350, toBlock: 132_000_000, reason: "the investigation's time limit was reached" }] };
        return ev;
      },
    });
    const c = await run("0xc3f45c63e97429bda97daddcc38269a26476a055", deps);
    const ops = c.sources.find((s) => /paymaster/.test(s.label))!;
    expect(ops.status).toBe("error");
    expect(ops.detail).toMatch(/^No operation was found in the part of the history that could be read\. Part of the history could not be read/);
    expect(ops.detail).not.toMatch(/has paid for no operation/);
  });

  it("partial wallet or mint history: no wallet is linked, and the reason is stated", async () => {
    const base = replay();
    const deps = replay({
      nomadAgent: async (n, id) => {
        const ev = structuredClone(await base.nomadAgent(n, id));
        if (!ev.ok) return ev;
        return { ...ev, wallet: null, ops: null, walletNote: "Part of the owner's wallet or mint history could not be read (the missing block ranges are listed in the limitations), so Solace does not link a wallet and a token here: a wallet or mint in those ranges could change the link.", scan: { ...ev.scan, gaps: [{ fromBlock: 1, toBlock: 2, reason: "the RPC timed out and the investigation's allowance for smaller-range retries was used up", what: "the agent tokens minted by 0x145d" }] } };
      },
    });
    const c = await run("nomad:agent:5", deps);
    expect(edge(c, "controls")).toHaveLength(0);
    expect(c.executions).toHaveLength(0);
    expect(c.sources.find((s) => s.label === "Nomad account factory")!.detail).toMatch(/That owner has at least 6 deployed agent wallets/);
    expect(c.limitations.join(" ")).toMatch(/Nomad agent #5: Part of the owner's wallet or mint history could not be read/);
  });

  it("an unreadable factory history is an error, never 'not a Nomad account'", async () => {
    const base = replay();
    const c1 = await run("nomad:agent:5", replay({
      nomadAgent: async (n, id) => {
        const ev = structuredClone(await base.nomadAgent(n, id));
        return ev.ok ? { ...ev, creatorAccount: null, creatorChecked: false, wallet: null, ops: null, walletNote: "The account factory's records could not be read completely, so Solace cannot tell whether the minting address is a Nomad account; no agent wallet is associated with the token." } : ev;
      },
    }));
    expect(c1.sources.find((s) => s.label === "Nomad account factory")).toMatchObject({ status: "error", detail: expect.stringMatching(/cannot tell whether the minting address is a Nomad account/) });
    const c2 = await run("0xc3f45c63e97429bda97daddcc38269a26476a055", replay({
      nomadAccount: async () => {
        throw Object.assign(new Error("The account factory's records could not be read completely, so Solace cannot tell whether this address is a Nomad account."), { name: "DataSourceError", code: "UNAVAILABLE" });
      },
    }));
    expect(c2.sources.find((s) => s.label === "Nomad account check")).toMatchObject({ status: "error" });
    expect(c2.sources.some((s) => /Not deployed by the account factory/.test(s.detail))).toBe(false);
  });

  it("swaps that cannot be told apart are shown one by one, with no amount attributed or merged", async () => {
    const base = replay();
    const deps = replay({
      nomadAccount: async (n, a) => {
        const ev = structuredClone(await base.nomadAccount(n, a));
        const op = ev.ops!.ops.find((o) => o.calls.some((c) => c.swap))!;
        const call = op.calls.find((c) => c.swap)!;
        const un = { ...call.swap!, paid: null, received: null, consistent: false, routerEventMatches: null, routerEvent: null, evidence: "unattributable" as const };
        op.calls = [...op.calls.filter((c) => !c.swap), { ...call, swap: un }, { ...call, swap: { ...un } }];
        return ev;
      },
    });
    const c = await run("0xc3f45c63e97429bda97daddcc38269a26476a055", deps);
    const step = c.executions.find((e) => e.source === "nomad-onchain")!.report.timeline.find((s) => s.type === "tool" && s.tool === "trade")!;
    expect(step.type === "tool" && step.label).toBe("trade (2 swaps)");
    expect(step.type === "tool" && step.status).toBe("succeeded");
    expect(step.type === "tool" && ((step.input ?? "").match(/amount received not attributable to this swap/g) ?? []).length).toBe(2);
    expect(step.type === "tool" && step.output).toMatch(/could not be told apart in the receipt/);
    const f = c.findings.filter((x) => /could not be checked one by one/.test(x.title));
    expect(f).toEqual([expect.objectContaining({ severity: "medium", basis: "derived" })]);
    expect(c.findings.some((x) => /reconciled/.test(x.title))).toBe(false);
    expect(c.summary).toMatch(/0 of which failed/);
  });

  it("does not touch other investigations: an EOA never triggers a Nomad lookup", async () => {
    let calls = 0;
    const deps = replay({ nomadAccount: async () => (calls++, { account: null, linkedMint: null, linkNote: null, mintedByAccount: [], ops: null, opsError: null, blockTimes: {}, tokens: {}, scan: { fromBlock: 0, toBlock: 0, logQueries: 0 } }) });
    await run("0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", deps);
    await run("nomad:nomad-ai", deps);
    expect(calls).toBe(0);
  });
});
