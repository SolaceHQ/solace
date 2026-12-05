import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/**
 * SDK beta, end to end against the production build with ingestion enabled for every workspace
 * (SOLACE_INGEST_ENABLED=1, SOLACE_INGEST_WORKSPACES=*; see playwright.config.ts): start a workspace,
 * create a write-only key, send runs over HTTP and with the real Python SDK, investigate them, revoke.
 */
test.describe.configure({ mode: "serial" });

const EXAMPLE = JSON.parse(readFileSync(join(process.cwd(), "docs/ingest/examples/failing-run.json"), "utf8"));

/** The shared example, with fresh ids and timestamps relative to now. */
function exampleBatch(runId = `run_${Date.now()}`) {
  const t0 = Date.now() - 30_000;
  return {
    ...EXAMPLE,
    sent_at: new Date().toISOString(),
    events: EXAMPLE.events.map((e: { seq: number; event_id: string }, i: number) => ({ ...e, run_id: runId, event_id: `${runId}-${i}`.padEnd(8, "0"), ts: new Date(t0 + e.seq * 1000).toISOString() })),
  };
}

async function createKey(page: Page, label: string): Promise<string> {
  await page.goto("/app/sdk");
  const start = page.getByRole("button", { name: "Start a workspace" });
  if (await start.isVisible()) {
    await start.click();
    await expect(page.getByRole("heading", { name: "Ingestion keys" })).toBeVisible();
  }
  const form = page.getByTestId("create-key-form");
  await form.getByLabel("Key name").fill(label);
  await form.getByRole("button", { name: "Create key" }).click();
  const value = page.getByTestId("new-key-value").first();
  await expect(value).toHaveText(/^solace_ik_[A-Za-z0-9_-]{43}$/);
  return (await value.textContent())!;
}

function python(): string | null {
  for (const bin of ["python3", "python"]) {
    try {
      execFileSync(bin, ["-c", "import sys; assert sys.version_info >= (3, 9)"], { stdio: "ignore" });
      return bin;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

let key = "";
/** The workspace cookie, carried between these serial tests (each test gets a fresh browser context). */
let cookies: Awaited<ReturnType<import("@playwright/test").BrowserContext["cookies"]>> = [];

test("the SDK page explains the beta, and a workspace is created only when asked", async ({ page, context }) => {
  await page.goto("/app/sdk");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Python SDK");
  await expect(page.getByText("Experimental · invite-only")).toBeVisible(); // SOLACE_INGEST_ADMISSION is not open here
  await expect(page.getByText("Agents sending events do not keep it alive")).toBeVisible();
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "SDK" })).toBeVisible();
});

test("a write-only key: shown once, accepted for ingestion, useless for reading", async ({ page }) => {
  key = await createKey(page, "e2e laptop");
  cookies = (await page.context().cookies()).filter((c) => c.name === "solace_workspace");
  expect(cookies).toHaveLength(1);
  await page.reload();
  await expect(page.getByTestId("new-key-value")).toHaveCount(0); // never shown again
  await expect(page.getByTestId("ingest-key")).toContainText("e2e laptop");
  await expect(page.getByTestId("ingest-key")).toContainText("never used");

  const batch = exampleBatch("run_http");
  const res = await page.request.post("/api/v1/ingest", { data: batch, headers: { authorization: `Bearer ${key}` } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ schema: "solace.ingest.v1", accepted: 6, duplicates: 0, rejected: [], min_flush_interval_ms: 10000 });
  // A retry of the same batch is safe; the same ids with different content are conflicts, not overwrites.
  const again = await page.request.post("/api/v1/ingest", { data: batch, headers: { authorization: `Bearer ${key}` } });
  expect(await again.json()).toMatchObject({ accepted: 0, duplicates: 6, rejected: [] });
  const altered = await page.request.post("/api/v1/ingest", { data: { ...batch, events: [{ ...batch.events[0], name: "changed" }] }, headers: { authorization: `Bearer ${key}` } });
  expect((await altered.json()).rejected[0].code).toBe("EVENT_ID_CONFLICT");
  // The key opens nothing: pages are cookie-only, and other API routes ignore it.
  const browserless = await page.context().browser()!.newContext();
  const asKey = await browserless.request.get("/app/sdk", { headers: { authorization: `Bearer ${key}` } });
  expect(await asKey.text()).not.toContain("run_http");
  expect((await browserless.request.get("/api/v1/ingest", { headers: { authorization: `Bearer ${key}` } })).status()).toBe(405);
  await browserless.close();
});

test("the run becomes an investigation built from the SDK's events", async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.goto("/app/sdk");
  const row = page.getByTestId("run-row").filter({ hasText: "run_http" });
  await expect(row).toContainText("fix failing tests");
  await expect(row).toContainText("Ended (failed)");
  await expect(row).toContainText("complete");
  await expect(page.getByTestId("key-counters")).toContainText("6 accepted · 6 duplicates · 1 rejected");
  await row.getByRole("link", { name: "Open" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
  await expect(page.getByText("Python SDK (experimental) · run")).toBeVisible();
  await expect(page.getByTestId("findings").locator("li")).toHaveCount(3);
  await expect(page.getByText("Content capture was off")).toBeVisible();
  await expect(page.getByText("Built from the events the SDK sent")).toBeVisible();
  await page.goto("/app/investigations");
  await expect(page.getByTestId("investigations-table")).toContainText("Python SDK");
});

test("the real Python SDK sends a run that is investigated the same way", async ({ page }) => {
  await page.context().addCookies(cookies);
  const bin = python();
  test.skip(!bin, "Python 3.9+ is not available");
  const out = execFileSync(bin!, ["sdk/python/examples/demo_agent.py"], {
    env: { ...process.env, SOLACE_INGEST_KEY: key, SOLACE_ENDPOINT: "http://127.0.0.1:3200", DEMO_RUN_NAME: "python demo run", PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf8",
    timeout: 60_000,
  });
  const report = JSON.parse(out.trim().split("\n").pop()!);
  expect(report.flush).toEqual({ delivered: 8, pending: 0, dropped: 0 });
  expect(report.stats.capture).toEqual({ inputs: false, outputs: false, errors: false, messages: false });

  await page.goto("/app/sdk");
  const row = page.getByTestId("run-row").filter({ hasText: "python demo run" });
  await expect(row).toContainText("Ended (failed)");
  await expect(row).toContainText("demo-agent");
  await row.getByRole("link", { name: "Open" }).click();
  const findings = page.getByTestId("findings");
  await expect(findings).toContainText("MaxIterationsReached");
  await expect(findings).toContainText("permission denied");
  await expect(findings).toContainText("never resolved");
  // Nothing the demo agent did with content left the process.
  await expect(page.locator("main")).not.toContainText("/workspace/config.yaml");
  await expect(page.locator("main")).not.toContainText("pytest -q");
});

test("a plain-Python agent (sync and async tools, retries, captured content) is attributed and redacted", async ({ page }) => {
  await page.context().addCookies(cookies);
  const bin = python();
  test.skip(!bin, "Python 3.9+ is not available");
  const out = execFileSync(bin!, ["sdk/python/examples/custom_agent.py"], {
    env: { ...process.env, SOLACE_INGEST_KEY: key, SOLACE_ENDPOINT: "http://127.0.0.1:3200", SOLACE_CAPTURE: "inputs,outputs,errors,messages", DEMO_RUN_NAME: "custom agent run", PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf8",
    timeout: 60_000,
  });
  const report = JSON.parse(out.trim().split("\n").pop()!);
  expect(report.flush).toEqual({ delivered: 18, pending: 0, dropped: 0 });
  expect(report.stats.dropped_total).toBe(0);
  expect(report.stats.capture).toEqual({ inputs: true, outputs: true, errors: true, messages: true });

  await page.goto("/app/sdk");
  const row = page.getByTestId("run-row").filter({ hasText: "custom agent run" });
  await expect(row).toContainText("Ended (failed)");
  await expect(row).toContainText("research-bot");
  await expect(row).toContainText("complete");
  await row.getByRole("link", { name: "Open" }).click();
  await expect(page.getByTestId("sdk-agent")).toHaveText("research-bot");
  const timeline = page.getByTestId("timeline");
  await expect(timeline).toContainText("fetch");
  await expect(timeline).toContainText("Retry of");
  await expect(timeline).toContainText("publish_report");
  await timeline.locator("details").evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  await expect(timeline).toContainText("Bearer [REDACTED]");
  await expect(page.locator("main")).not.toContainText("sk-live-7d1e2f3a4b5c6d7e8f9a0b1c");
  await expect(page.locator("main")).toContainText("redacted in two passes");
  await expect(page.locator("main")).toContainText("again by the Solace server before storing");
  await page.goto("/app/investigations");
  await expect(page.locator("main")).toContainText("research-bot (Python SDK)");
});

test("rotating a key shows the new key once, invalidates the old key, and the new key works", async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.goto("/app/sdk");
  await expect(page.getByTestId("ingest-key")).toHaveCount(1);
  await page.getByTestId("ingest-key").getByRole("button", { name: "Rotate" }).click();
  // Regression: the new key used to vanish with the old key's row. It is shown above the list.
  const shown = page.getByTestId("rotated-key");
  await expect(shown).toContainText("the old key is revoked");
  const value = shown.getByTestId("new-key-value");
  await expect(value).toHaveText(/^solace_ik_[A-Za-z0-9_-]{43}$/);
  const rotated = (await value.textContent())!;
  expect(rotated).not.toBe(key);
  const rows = page.getByTestId("ingest-key");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Revoked" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "never used" })).toContainText(rotated.slice(0, 16));
  await expect(rows.filter({ hasText: "never used" }).getByRole("button", { name: "Rotate" })).toBeVisible();

  // Shown once: gone after a reload.
  await page.reload();
  await expect(page.getByTestId("rotated-key")).toHaveCount(0);
  await expect(page.getByTestId("new-key-value")).toHaveCount(0);

  const old = await page.request.post("/api/v1/ingest", { data: exampleBatch("run_old_key"), headers: { authorization: `Bearer ${key}` } });
  expect(old.status()).toBe(401);
  expect((await old.json()).error.code).toBe("UNAUTHENTICATED");
  const fresh = await page.request.post("/api/v1/ingest", { data: exampleBatch("run_rotated_key"), headers: { authorization: `Bearer ${rotated}` } });
  expect(fresh.status()).toBe(200);
  expect((await fresh.json()).accepted).toBe(6);
  await page.goto("/app/sdk");
  await expect(page.getByTestId("run-row").filter({ hasText: "run_rotated_key" })).toHaveCount(1);
  await expect(page.getByTestId("run-row").filter({ hasText: "run_old_key" })).toHaveCount(0);
  await page.goto("/app/activity");
  await expect(page.getByTestId("activity")).toContainText("Rotated ingestion key");
  key = rotated;
});

test("another browser sees none of it; a revoked key is refused", async ({ page, browser }) => {
  await page.context().addCookies(cookies);
  const other = await (await browser.newContext()).newPage();
  await other.goto("/app/investigations");
  await expect(other.getByText("No investigations yet")).toBeVisible();
  await other.goto("/app/sdk");
  await expect(other.getByTestId("run-row")).toHaveCount(0);

  await page.goto("/app/sdk");
  await page.getByTestId("ingest-key").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("The key was revoked.")).toBeVisible();
  const res = await page.request.post("/api/v1/ingest", { data: exampleBatch("run_after_revoke"), headers: { authorization: `Bearer ${key}` } });
  expect(res.status()).toBe(401);
  expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  await page.goto("/app/activity");
  await expect(page.getByTestId("activity")).toContainText("Revoked ingestion key");
});
