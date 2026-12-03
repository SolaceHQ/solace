import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { envelope, EVENT_TYPES, ingestEvent, ingestJsonSchema, REJECTION_CODES, REQUEST_ERRORS } from "./contract";

/**
 * The contract is consistent everywhere it appears: the committed JSON Schema (used by SDKs and their
 * tests) is exactly what contract.ts generates, the shared examples are valid, and the documentation
 * lists every event type and error code.
 */
const root = process.cwd();
const schemaFile = join(root, "docs/ingest/solace.ingest.v1.schema.json");
const examplesDir = join(root, "docs/ingest/examples");
const serialise = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

describe("solace.ingest.v1 contract", () => {
  it("the committed JSON Schema matches contract.ts (run with SOLACE_UPDATE_SCHEMA=1 to regenerate)", () => {
    const generated = serialise(ingestJsonSchema());
    if (process.env.SOLACE_UPDATE_SCHEMA === "1") writeFileSync(schemaFile, generated);
    expect(readFileSync(schemaFile, "utf8")).toBe(generated);
  });

  it("every shared example is a valid envelope with valid events", () => {
    const files = readdirSync(examplesDir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      const body = JSON.parse(readFileSync(join(examplesDir, f), "utf8"));
      expect(envelope.safeParse(body).success, f).toBe(true);
      for (const e of body.events) expect(ingestEvent.safeParse(e).success, `${f} ${e.event_id}`).toBe(true);
    }
  });

  it("docs/ingestion.md documents every event type and error code", () => {
    const doc = readFileSync(join(root, "docs/ingestion.md"), "utf8");
    for (const t of EVENT_TYPES) expect(doc, t).toContain(`\`${t}\``);
    for (const c of [...REJECTION_CODES, ...Object.keys(REQUEST_ERRORS)]) expect(doc, c).toContain(`\`${c}\``);
  });

  it("unknown fields are ignored; content fields have hard caps", () => {
    const base = { event_id: "abcdefgh", run_id: "r", seq: 0, ts: "2026-12-03T12:00:00Z" };
    expect(ingestEvent.safeParse({ ...base, type: "run.start", name: "x", future: true }).success).toBe(true);
    expect(ingestEvent.safeParse({ ...base, type: "message", role: "user", text: "x".repeat(8_001) }).success).toBe(false);
    expect(ingestEvent.safeParse({ ...base, ts: "2026-12-03T12:00:00", type: "run.start", name: "x" }).success).toBe(false);
    expect(ingestEvent.safeParse({ ...base, type: "tool.start", span_id: "s", tool: "t", fingerprint: "XYZ" }).success).toBe(false);
  });
});
