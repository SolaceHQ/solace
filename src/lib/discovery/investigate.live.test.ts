import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Deps } from "./investigate";

/**
 * Real public data, live. Runs only with SOLACE_LIVE=1 (needs the Robinhood Chain RPC and the public
 * feed; Node behind a proxy also needs NODE_USE_ENV_PROXY=1). With SOLACE_RECORD=1 it records every
 * source response to __fixtures__/live/, which investigate.test.ts replays deterministically.
 * Not part of `npm run check`.
 */
const live = process.env.SOLACE_LIVE === "1";
const { investigateIdentifier, defaultDeps } = await import("./investigate");

export const LIVE_SUBJECTS = [
  "nomad:nomad-ai",
  "erc8004:26287",
  "0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a",
  "0x026507179d0d5dbddf89ffe9693683e7247fc22982ef01a14337881cbdd543ac",
  "0xed9997da9bd5d6fe1ce50aa7efc90e6bbb6bc64b",
  "erc8004:999999999",
];

/**
 * Nomad (experimental): agent tokens with and without a linked wallet, an agent wallet, a creator's main
 * account with more operations than are decoded, and a token that does not exist. Recorded separately to
 * __fixtures__/nomad-recording.json so re-recording one set never changes the other's evidence.
 */
export const NOMAD_SUBJECTS = [
  "nomad:agent:5",
  "nomad:agent:14",
  "nomad:agent:1",
  "0xc3f45c63e97429bda97daddcc38269a26476a055",
  "0x145ddee0c5a581a960f818a59d9a45d5d6067a5f",
  "nomad:agent:999",
];

function recording(deps: Deps, calls: Record<string, unknown>): Deps {
  const rec = <A extends unknown[], R>(name: string, f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    const key = `${name}:${JSON.stringify(a.filter((x) => typeof x !== "string" || !/^\d{4}-\d\d-\d\dT/.test(x)))}`;
    try {
      const r = await f(...a);
      calls[key] = { ok: r };
      return r;
    } catch (e) {
      calls[key] = { error: { name: (e as Error).name, code: (e as { code?: string }).code ?? null, message: (e as Error).message } };
      throw e;
    }
  };
  return { walletEvidence: rec("walletEvidence", deps.walletEvidence), txEvidence: rec("txEvidence", deps.txEvidence), resolveErc8004: rec("resolveErc8004", deps.resolveErc8004), identityHistory: rec("identityHistory", deps.identityHistory), readFeed: rec("readFeed", deps.readFeed), nomadAgent: rec("nomadAgent", deps.nomadAgent), nomadAccount: rec("nomadAccount", deps.nomadAccount), workspaceRuns: deps.workspaceRuns };
}

function liveSuite(title: string, subjects: string[], file: string) {
  describe.skipIf(!live)(title, () => {
    const calls: Record<string, unknown> = {};
    const deps = recording(defaultDeps(async () => []), calls);
    const out: Record<string, unknown> = {};
    for (const q of subjects) {
      it(q, async () => {
        const c = await investigateIdentifier(q, { workspaceId: null, deps });
        out[q] = c;
        expect(c.schema).toBe("solace.agent-case.v1");
        if (process.env.SOLACE_LIVE_OUT) writeFileSync(process.env.SOLACE_LIVE_OUT, JSON.stringify(out, null, 1));
        if (process.env.SOLACE_RECORD === "1") {
          const dir = join(__dirname, "__fixtures__");
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, file), JSON.stringify({ recordedAt: new Date().toISOString(), calls }, null, 1));
        }
      }, 300_000);
    }
  });
}

const only = process.env.SOLACE_LIVE_ONLY;
if (!only || only === "core") liveSuite("live public data", LIVE_SUBJECTS, "live-recording.json");
if (!only || only === "nomad") liveSuite("live Nomad data (experimental)", NOMAD_SUBJECTS, "nomad-recording.json");
