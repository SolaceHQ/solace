import { test, expect } from "./fixtures";

/**
 * The experimental Nomad connector off (SOLACE_NOMAD_ENABLED unset), as in production: nothing of it is
 * reachable, and Solace behaves as it did at commit 734f55f, before the connector existed.
 * Runs on the default server (PORT); e2e/nomad-on.spec.ts covers the connector switched on.
 */
const NOMAD_AGENTS_CAIP = "eip155:4663:0x3F122eA365e4B6b576d859FdF70b17080290bB4F:3";
const BEFORE_NOMAD = ["robinhood-chain", "erc8004", "directory", "public-feed", "import-opentelemetry", "import-openai-agents", "import-openhands", "openhands", "solace-sdk", "langchain", "crewai", "autogen-llamaindex", "anthropic", "langsmith-langfuse", "otlp-live", "evm-chains"];

test("the investigate page lists no Nomad connector and no Nomad agent example", async ({ page }) => {
  await page.goto("/app/investigate");
  const rows = page.getByTestId("connectors-table").locator("[data-connector]");
  await expect(rows).toHaveCount(BEFORE_NOMAD.length);
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-connector")))).toEqual(BEFORE_NOMAD);
  const body = page.locator("main");
  await expect(body).not.toContainText("nomad:agent");
  await expect(body).not.toContainText("Nomad agents (on-chain)");
  await expect(body).not.toContainText("Nomad run records");
  await expect(page.getByRole("link", { name: "nomad:agent:5" })).toHaveCount(0);
  // The examples of 734f55f, unchanged.
  for (const q of ["nomad:nomad-ai", "erc8004:26287", "0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a"]) await expect(page.getByRole("link", { name: q, exact: true })).toBeVisible();
});

test("the discovery API neither recognises a Nomad agent token nor names the Nomad connector", async ({ request }) => {
  const token = await (await request.get("/api/v1/discover?q=nomad%3Aagent%3A5")).json();
  expect(token.identifier).toEqual({ kind: "workspace-ref", value: "nomad:agent:5", input: "nomad:agent:5" });
  expect(token.sources.map((s: { id: string }) => s.id)).toEqual(["solace-sdk", "openhands"]);

  const caip = await (await request.get(`/api/v1/discover?q=${encodeURIComponent(NOMAD_AGENTS_CAIP)}`)).json();
  expect(caip.identifier.kind).toBe("unsupported");
  expect(caip.identifier.reason).toMatch(/is not a known ERC-8004 Identity Registry/);
  expect(caip.investigate).toBeNull();

  // A contract address (here NomadAgents itself) lists the sources it did before: no Nomad lookup is offered.
  const addr = await (await request.get("/api/v1/discover?q=0x3f122ea365e4b6b576d859fdf70b17080290bb4f")).json();
  expect(addr.sources.map((s: { id: string }) => s.id)).toEqual(["robinhood-chain", "directory"]);

  const bad = await (await request.get("/api/v1/discover?q=hello%20world!")).json();
  expect(bad.identifier.kind).toBe("unrecognised");
  expect(bad.identifier.reason).not.toMatch(/nomad:agent/);
  expect(JSON.stringify([token, caip, addr, bad])).not.toMatch(/nomad-onchain|nomad-runs/);
});

test("investigating nomad:agent:<id> looks it up in this workspace, as before, and fetches nothing from Nomad", async ({ page }) => {
  await page.goto("/app/investigate?q=nomad%3Aagent%3A5");
  await page.getByRole("button", { name: "Investigate", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 60_000 });
  const sources = page.getByTestId("case-sources");
  // The workspace lookup of 734f55f, the only source consulted (a fresh browser has no workspace yet).
  await expect(sources).toContainText("This workspace");
  await expect(sources).toContainText("Nothing found");
  await expect(sources.locator("tbody tr")).toHaveCount(1);
  await expect(sources.locator("[data-source]")).toHaveAttribute("data-source", "workspace");
  await expect(page.locator("main")).not.toContainText("Nomad agents (on-chain)");
});
