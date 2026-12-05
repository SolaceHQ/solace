import { test, expect } from "./fixtures";

/**
 * Public self-serve onboarding, against a server configured like production: ingestion on, self-serve
 * admission open, nobody on the operator allowlist (see playwright.config.ts). A visitor accepts the
 * terms, gets a workspace admitted, creates a key and ingests; another browser cannot see any of it.
 */
test.describe.configure({ mode: "serial" });

test("a visitor signs up from the SDK page, creates a key and ingests; isolation holds", async ({ page, browser, request }) => {
  await page.goto("/app/sdk");
  await expect(page.getByText("Experimental · public beta")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Get started with the Python SDK" })).toBeVisible();
  await expect(page.getByRole("link", { name: "terms" })).toHaveAttribute("href", "/terms");
  await expect(page.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy");

  // Without accepting, nothing happens (the checkbox is required).
  const join = page.getByRole("button", { name: "Create a workspace and enable SDK ingestion" });
  await join.click();
  await expect(page.getByRole("heading", { name: "Ingestion keys" })).toHaveCount(0);

  await page.getByRole("checkbox").check();
  await join.click();
  await expect(page.getByText("SDK ingestion is enabled for this workspace.")).toBeVisible();
  const form = page.getByTestId("create-key-form");
  await form.getByLabel("Key name").fill("e2e");
  await form.getByRole("button", { name: "Create key" }).click();
  const key = (await page.getByTestId("new-key-value").textContent())!;
  expect(key).toMatch(/^solace_ik_[A-Za-z0-9_-]{43}$/);

  const now = Date.now();
  const batch = {
    schema: "solace.ingest.v1",
    sdk: { name: "solace-python", version: "0.1.0" },
    sent_at: new Date(now).toISOString(),
    capture: { inputs: false, outputs: false, errors: false, messages: false },
    events: [
      { event_id: `open-${now}-0`, run_id: `open-run-${now}`, seq: 0, type: "run.start", ts: new Date(now - 2000).toISOString(), name: "public onboarding run", agent: "e2e" },
      { event_id: `open-${now}-1`, run_id: `open-run-${now}`, seq: 1, type: "run.end", ts: new Date(now - 1000).toISOString(), status: "succeeded", dropped: 0 },
    ],
  };
  const r = await request.post("/api/v1/ingest", { data: batch, headers: { authorization: `Bearer ${key}` } });
  expect(r.status()).toBe(200);
  expect((await r.json()).accepted).toBe(2);
  await page.goto("/app/sdk");
  await expect(page.getByTestId("run-row").filter({ hasText: "public onboarding run" })).toBeVisible();

  // Another browser: a fresh, unadmitted visitor sees the sign-up, and none of the first workspace's runs.
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await p2.goto("/app/sdk");
  await expect(p2.getByRole("heading", { name: "Get started with the Python SDK" })).toBeVisible();
  await expect(p2.getByText("public onboarding run")).toHaveCount(0);
  await other.close();
});

test("the legal pages are public and linked from the footer", async ({ page }) => {
  for (const [path, heading] of [["/privacy", "Privacy policy"], ["/terms", "Terms of use"]] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
  }
  await page.goto("/");
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
});
