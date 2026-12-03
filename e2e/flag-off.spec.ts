import { execFileSync } from "node:child_process";
import { test, expect } from "./fixtures";

/**
 * Production configuration: the same build served with SOLACE_INGEST_ENABLED unset (the "flag-off"
 * project in playwright.config.ts, port 3201). Every part of SDK ingestion must be unreachable, and the
 * existing OpenHands workspace must work exactly as before.
 */
test.describe.configure({ mode: "serial" });

const MOCK_OPENHANDS = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
const BATCH = { schema: "solace.ingest.v1", sdk: { name: "solace-python", version: "0.1.0" }, sent_at: new Date().toISOString(), capture: { inputs: false, outputs: false, errors: false, messages: false }, events: [{}] };

test("the ingest endpoint does not exist: 404 INGEST_DISABLED before any authentication", async ({ request }) => {
  const variants: Record<string, string>[] = [{}, { authorization: `Bearer solace_ik_${"A".repeat(43)}` }, { authorization: "Bearer junk" }];
  for (const headers of variants) {
    const res = await request.post("/api/v1/ingest", { data: BATCH, headers });
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "INGEST_DISABLED", message: "SDK ingestion is not enabled on this deployment." } });
  }
  // A large or malformed body changes nothing: the flag is checked first.
  const junk = await request.post("/api/v1/ingest", { data: "not json", headers: { "content-type": "text/plain" } });
  expect(junk.status()).toBe(404);
});

test("no SDK navigation, and the SDK page offers nothing: no workspace, no keys", async ({ page, context }) => {
  await page.goto("/app");
  const nav = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect(nav.getByRole("link", { name: "Overview" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "SDK" })).toHaveCount(0);
  await page.goto("/app/sdk");
  await expect(page.getByText("Not enabled on this deployment")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a workspace" })).toHaveCount(0);
  await expect(page.getByTestId("create-key-form")).toHaveCount(0);
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);
});

test("the OpenHands workflow is unchanged: connect, verify, investigate, report", async ({ page }) => {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
  await expect(page.getByRole("heading", { level: 1, name: "Fix failing config writer" })).toBeVisible();
  await expect(page.getByTestId("findings").locator("li")).toHaveCount(3);
  await page.goto("/app");
  await expect(page.getByTestId("overview-metrics")).toContainText("Events reconstructed14");
  // Recovery does not depend on the SDK flag: the settings show this browser and the transfer options.
  await page.goto("/app/settings");
  await expect(page.getByTestId("browser-row")).toHaveCount(1);
  await expect(page.getByTestId("browser-row")).toContainText("This browser");
  await expect(page.getByTestId("transfer-link-form")).toBeVisible();
});

test("the real Python SDK against this deployment: stops with a 'disabled' error, never blamed on the key, and counts every lost event", async () => {
  let bin: string | null = null;
  for (const b of ["python3", "python"]) {
    try {
      execFileSync(b, ["-c", "import sys; assert sys.version_info >= (3, 9)"], { stdio: "ignore" });
      bin = b;
      break;
    } catch {
      /* next */
    }
  }
  test.skip(!bin, "Python 3.9+ is not available");
  let stdout = "";
  let stderr = "";
  let code = 0;
  try {
    stdout = execFileSync(bin!, ["sdk/python/examples/custom_agent.py"], {
      env: { ...process.env, SOLACE_INGEST_KEY: `solace_ik_${"A".repeat(43)}`, SOLACE_ENDPOINT: "http://127.0.0.1:3201", PYTHONDONTWRITEBYTECODE: "1" },
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    code = err.status;
    stdout = err.stdout;
    stderr = err.stderr;
  }
  expect(code).toBe(2);
  const { flush, stats } = JSON.parse(stdout.trim().split("\n").pop()!);
  expect(flush).toEqual({ delivered: 0, pending: 0, dropped: 17 });
  expect(stats.disabled).toBe("INGEST_DISABLED");
  expect(stats.disabled_reason).toBe("disabled");
  expect(stats.dropped.disabled).toBe(17);
  expect(stats.dropped.auth).toBe(0);
  expect(stats.last_error).toMatch(/^disabled: 404 INGEST_DISABLED/);
  expect(stats.disabled_message).toContain("not enabled on the Solace deployment");
  expect(stats.disabled_message).not.toContain("SOLACE_INGEST_KEY");
  expect(stderr).toContain("not enabled on the Solace deployment");
  expect(stderr).toContain("(disabled)");
  expect(stderr).not.toContain("(auth)");
  expect(stderr).not.toContain("check SOLACE_INGEST_KEY");
});
