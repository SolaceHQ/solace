import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { reconstructConversation } from "../reconstruct";
import { GOLDEN_CASES } from "./corpus";

/**
 * Golden reports: the OpenHands reconstruction must keep producing byte-identical reports (same
 * fields, values and key order as stored in the database) for every corpus case. The stored files were
 * generated before the normalisation refactor.
 *
 * A missing file fails the test. To add a case, or to change a report deliberately, run once with
 * SOLACE_UPDATE_GOLDEN=1 and review the diff of the written files.
 */
const dir = join(process.cwd(), "src/lib/agents/__golden__");
const serialise = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

describe("golden OpenHands reports (byte-identical output)", () => {
  for (const [name, c] of Object.entries(GOLDEN_CASES)) {
    it(name, () => {
      const actual = serialise(reconstructConversation(c.conv, c.events, c.opts));
      const file = join(dir, `${name}.json`);
      if (process.env.SOLACE_UPDATE_GOLDEN === "1") writeFileSync(file, actual);
      expect(existsSync(file), `missing golden file ${name}.json (run with SOLACE_UPDATE_GOLDEN=1 to create it)`).toBe(true);
      expect(actual).toBe(readFileSync(file, "utf8"));
    });
  }

  it("every stored report has a corpus case", () => {
    const names = new Set(Object.keys(GOLDEN_CASES).map((n) => `${n}.json`));
    const stored = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(stored.filter((f) => !names.has(f))).toEqual([]);
  });
});

