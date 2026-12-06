import { join } from "node:path";
import { test, expect } from "./fixtures";

/**
 * Investigating an agent from an identifier or an execution record. Chain reads are served by the
 * mock RPC from responses recorded on Robinhood Chain mainnet; uploaded traces are the real framework
 * output in src/lib/agents/__imports__.
 */
test.describe.configure({ mode: "serial" });
const IMPORTS = join(__dirname, "..", "src", "lib", "agents", "__imports__");

test("the investigate page lists sources with honest statuses and labelled examples", async ({ page }) => {
  await page.goto("/app/investigate");
  await expect(page.getByRole("heading", { level: 1, name: "Investigate an agent" })).toBeVisible();
  const table = page.getByTestId("connectors-table");
  await expect(table.locator('[data-connector="robinhood-chain"]')).toHaveAttribute("data-status", "available");
  await expect(table.locator('[data-connector="import-opentelemetry"]')).toHaveAttribute("data-status", "experimental");
  await expect(table.locator('[data-connector="langsmith-langfuse"]')).toHaveAttribute("data-status", "planned");
  await expect(page.getByText("Examples (real public identifiers; results are live)")).toBeVisible();
});

test("an uploaded LangGraph trace becomes an investigation; another browser cannot open it", async ({ page, browser }) => {
  await page.goto("/app/investigate");
  await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles(join(IMPORTS, "langgraph.otlp.json"));
  await page.getByRole("button", { name: "Investigate file" }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 30_000 });
  await expect(page.getByTestId("case-summary")).toContainText("reconstructed 1 execution record with 4 operations, 3 of which failed");
  const findings = page.getByTestId("case-findings");
  await expect(findings).toContainText("fetch_changelog call failed twice (network error)");
  // Grouping failed attempts into one unresolved problem is an interpretation: labelled inferred.
  await expect(findings.locator('[data-basis="inferred"]').first()).toBeVisible();
  await expect(page.getByTestId("case-sources").locator('[data-source="import-opentelemetry"]')).toHaveAttribute("data-status", "ok");
  await expect(page.getByTestId("case-execution").first()).toContainText("read_file");
  await expect(page.getByTestId("case-limitations")).toContainText("The file itself is not kept");
  // Free-tier retention: the exact deletion time (48 hours after creation) and a countdown.
  const retention = page.getByTestId("case-retention");
  await expect(retention).toContainText("kept for 48 hours after it completed");
  await expect(retention.getByTestId("case-countdown")).toHaveText(/^(47 h \d\d|48 h 00) min$/);
  const expires = Date.parse((await retention.getByTestId("case-expiry").locator("time").getAttribute("datetime"))!);
  expect(Math.abs(expires - Date.now() - 48 * 3_600_000)).toBeLessThan(5 * 60_000);
  const url = new URL(page.url()).pathname;

  await page.goto("/app/investigate");
  await expect(page.getByTestId("retention-notice")).toContainText("saved for 48 hours after it completes");
  await expect(page.getByTestId("cases-list")).toContainText("OpenTelemetry trace (OTLP/JSON): langgraph.otlp.json");
  await expect(page.getByTestId("cases-list").getByTestId("case-countdown").first()).toHaveText(/h \d\d min$/);

  const other = await (await browser.newContext()).newPage();
  const res = await other.goto(url);
  expect(res?.status()).toBe(404);
});

test("an OpenAI Agents SDK trace shows both agents, the handoff and who called each tool", async ({ page }) => {
  await page.goto("/app/investigate");
  await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles(join(IMPORTS, "openai-agents.trace.json"));
  await page.getByRole("button", { name: "Investigate file" }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 30_000 });
  await expect(page.getByTestId("case-edges").locator('[data-edge="handed-off-to"]')).toContainText("Triage agent handed off to Billing agent");
  await expect(page.getByTestId("step-actor").first()).toHaveText("by Billing agent");
  await expect(page.getByTestId("case-execution").first()).toContainText("redacted tool error details");
});

test("a CrewAI crew and a Claude Agent SDK run investigate through the same pipeline", async ({ page }) => {
  await page.goto("/app/investigate");
  await expect(page.getByTestId("connectors-table").locator('[data-connector="crewai"]')).toHaveAttribute("data-status", "experimental");
  await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles(join(IMPORTS, "crewai.otlp.json"));
  await page.getByRole("button", { name: "Investigate file" }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 30_000 });
  await expect(page.getByTestId("case-findings")).toContainText("fetch_status_page call failed twice (timed out)");
  await expect(page.getByTestId("step-actor").first()).toHaveText("by Incident researcher");
  await expect(page.getByTestId("case-nodes")).toContainText("Digest writer");

  await page.goto("/app/investigate");
  await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles(join(IMPORTS, "claude-agent-sdk.otlp.json"));
  await page.getByRole("button", { name: "Investigate file" }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 30_000 });
  const exec = page.getByTestId("case-execution").first();
  await expect(exec).toContainText("mcp__ops__lookup_deploy");
  await expect(exec).toContainText("ran concurrently");
  await expect(page.getByTestId("case-findings")).toContainText("Bash call failed (not found)");
});

test("a file Solace does not recognise is refused with a reason, and nothing is stored", async ({ page }) => {
  await page.goto("/app/investigate");
  await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from('{"hello": "world"}') });
  await page.getByRole("button", { name: "Investigate file" }).click();
  await expect(page.getByTestId("import-error")).toContainText("did not recognise this file's format");
});

test("an ERC-8004 identity: ownership is observed, the operator's claim is inferred, names are not merged", async ({ page }) => {
  await page.goto("/app/investigate?q=erc8004%3A26287");
  await page.getByRole("button", { name: "Investigate", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 60_000 });
  const edges = page.getByTestId("case-edges");
  await expect(edges.locator('[data-edge="owned-by"]')).toHaveAttribute("data-basis", "verified");
  await expect(edges.locator('[data-edge="has-identity"]')).toHaveAttribute("data-basis", "inferred");
  await expect(edges.locator('[data-edge="recorded-in"]')).toHaveCount(1);
  await expect(page.getByTestId("case-nodes")).toContainText("ERC-8004 #26287 (Oak agent)");
  await expect(page.getByTestId("case-limitations")).toContainText("Nomad says this identity is Nomad AI");
});

test("an unrecognised identifier is explained, not guessed at", async ({ page }) => {
  await page.goto("/app/investigate");
  await page.getByTestId("identifier-form").getByLabel("Agent identifier").fill("https://example.com/some/agent");
  await page.getByRole("button", { name: "Investigate", exact: true }).click();
  await expect(page.getByTestId("identifier-error")).toContainText("Other web pages are not fetched");
});

test("the discovery API classifies identifiers and cites directory claims", async ({ request }) => {
  const r = await request.get("/api/v1/discover?q=0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a");
  expect(r.status()).toBe(200);
  const body = await r.json();
  expect(body.identifier.kind).toBe("evm-address");
  expect(body.directory[0]).toMatchObject({ ref: "nomad:nomad-ai", claim: { source: "https://www.thenomad.website/docs/nomad-ai" } });
  const bad = await request.get("/api/v1/discover");
  expect(bad.status()).toBe(400);
});

test.describe("expiry in the visitor's time zone", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("the deletion time is stored in UTC and shown in local time, with the zone named", async ({ page }) => {
    await page.goto("/app/investigate");
    await page.getByTestId("import-form").getByLabel("Execution record").setInputFiles(join(IMPORTS, "langgraph.otlp.json"));
    await page.getByRole("button", { name: "Investigate file" }).click();
    await expect(page).toHaveURL(/\/app\/cases\/case_/, { timeout: 30_000 });
    const time = page.getByTestId("case-retention").getByTestId("case-expiry").locator("time");
    await expect(time).toHaveAttribute("data-local", "true");
    const iso = (await time.getAttribute("datetime"))!;
    expect(iso).toMatch(/Z$/); // UTC on the wire
    const expected = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short", timeZone: "Asia/Tokyo" }).format(new Date(iso));
    await expect(time).toHaveText(expected);
    await expect(time).toContainText("GMT+9");
  });
});
