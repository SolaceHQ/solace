import { test, expect } from "./fixtures";

/**
 * The experimental Nomad connector switched on (SOLACE_NOMAD_ENABLED=1, NOMAD_PORT). Its investigation
 * logic is tested on recorded mainnet data in src/lib/discovery/investigate.test.ts; these tests check it
 * is reachable from the page and the API, and honestly labelled. They make no chain request.
 */
test("the investigate page lists both Nomad connectors with honest statuses, and the Nomad agent example", async ({ page }) => {
  await page.goto("/app/investigate");
  const table = page.getByTestId("connectors-table");
  const onchain = table.locator('[data-connector="nomad-onchain"]');
  await expect(onchain).toHaveAttribute("data-status", "experimental");
  await expect(onchain).toContainText("Nomad agents (on-chain)");
  // The runner is an inference, never stated as fact.
  await expect(onchain).toContainText("that a session key is Nomad's runner is an inference");
  await expect(onchain).not.toContainText("the owner or Nomad's runner");
  await expect(table.locator('[data-connector="nomad-runs"]')).toHaveAttribute("data-status", "planned");
  await expect(page.getByRole("link", { name: "nomad:agent:5", exact: true })).toBeVisible();
});

test("the discovery API recognises Nomad agent tokens and names the Nomad connector", async ({ request }) => {
  const token = await (await request.get("/api/v1/discover?q=nomad%3Aagent%3A5")).json();
  expect(token.identifier).toMatchObject({ kind: "nomad-agent", value: "eip155:4663:0x3f122ea365e4b6b576d859fdf70b17080290bb4f:5", agentId: "5" });
  expect(token.sources.map((s: { id: string }) => s.id)).toEqual(["nomad-onchain", "robinhood-chain"]);
  expect(token.investigate).toBe("/app/investigate?q=nomad%3Aagent%3A5");

  const caip = await (await request.get(`/api/v1/discover?q=${encodeURIComponent("eip155:4663:0x3F122eA365e4B6b576d859FdF70b17080290bB4F:3")}`)).json();
  expect(caip.identifier).toMatchObject({ kind: "nomad-agent", agentId: "3" });

  const addr = await (await request.get("/api/v1/discover?q=0x3f122ea365e4b6b576d859fdf70b17080290bb4f")).json();
  expect(addr.sources.map((s: { id: string }) => s.id)).toEqual(["robinhood-chain", "directory", "nomad-onchain"]);
});

test("the identifier form takes the Nomad agent token form (token 0 is refused with a reason, before any lookup)", async ({ page }) => {
  await page.goto("/app/investigate");
  await page.getByTestId("identifier-form").getByLabel("Agent identifier").fill("nomad:agent:0");
  await page.getByRole("button", { name: "Investigate", exact: true }).click();
  await expect(page.getByTestId("identifier-error")).toContainText("Nomad agent tokens are numbered from 1.");
});
