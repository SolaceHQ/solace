import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECTORS, listConnectors } from "./connectors";
import { NOMAD_CONNECTOR_IDS, nomadEnabled } from "./nomadFlag";

/** The connector list of commit 734f55f, before the Nomad connector, in order. */
const BEFORE_NOMAD = ["robinhood-chain", "erc8004", "directory", "public-feed", "import-opentelemetry", "import-openai-agents", "import-openhands", "openhands", "solace-sdk", "langchain", "crewai", "autogen-llamaindex", "anthropic", "langsmith-langfuse", "otlp-live", "evm-chains"];

afterEach(() => vi.unstubAllEnvs());

describe("connector list and the Nomad flag", () => {
  it("off by default: the list is exactly the one before the Nomad connector", () => {
    vi.stubEnv("SOLACE_NOMAD_ENABLED", undefined);
    expect(nomadEnabled()).toBe(false);
    expect(listConnectors().map((c) => c.id)).toEqual(BEFORE_NOMAD);
    expect(JSON.stringify(listConnectors())).not.toMatch(/nomad:agent|Nomad agents \(on-chain\)|Nomad run records/);
  });

  it("only the exact value 1 turns it on", () => {
    for (const v of ["", "0", "true", "yes", " 1"]) {
      vi.stubEnv("SOLACE_NOMAD_ENABLED", v);
      expect(listConnectors().map((c) => c.id), JSON.stringify(v)).toEqual(BEFORE_NOMAD);
    }
    vi.stubEnv("SOLACE_NOMAD_ENABLED", "1");
    expect(nomadEnabled()).toBe(true);
  });

  it("on: the two Nomad rows appear, honestly labelled, and nothing else changes", () => {
    vi.stubEnv("SOLACE_NOMAD_ENABLED", "1");
    const ids = listConnectors().map((c) => c.id);
    expect(ids.filter((id) => !NOMAD_CONNECTOR_IDS.includes(id))).toEqual(BEFORE_NOMAD);
    expect(listConnectors().find((c) => c.id === "nomad-onchain")).toMatchObject({ status: "experimental" });
    expect(listConnectors().find((c) => c.id === "nomad-runs")).toMatchObject({ status: "planned" });
  });

  it("the Nomad connector never states as fact that Nomad's runner signed an operation", () => {
    const row = CONNECTORS.find((c) => c.id === "nomad-onchain")!;
    expect(row.evidence).not.toMatch(/the owner or Nomad's runner/);
    expect(row.evidence).toMatch(/signing key is derived/);
    expect(row.evidence).toMatch(/Nomad's runner is an inference/);
  });
});
