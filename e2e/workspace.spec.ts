import type { Browser, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/**
 * The public product without accounts: landing page into the open workspace, anonymous per-browser
 * workspaces, agent connection and investigation, isolation between browsers, and key handling.
 * Backed by an in-memory database and the mock OpenHands API in e2e/mock-rpc.ts
 * ("e2e-good-key" works, "e2e-empty-key" has no conversations, anything else is rejected).
 */
test.describe.configure({ mode: "serial" });

const MOCK_OPENHANDS = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;

async function connect(page: Page, key: string, name?: string) {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  if (name) await form.getByLabel("Connection name").fill(name);
  await form.getByLabel("OpenHands API key").fill(key);
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
}

/** A browser with a connected agent and one investigation; returns the investigation URL. */
async function investigated(page: Page) {
  await connect(page, "e2e-good-key");
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
  return new URL(page.url()).pathname;
}

async function freshPage(browser: Browser) {
  return (await browser.newContext()).newPage();
}

test("landing page leads straight into the workspace: no log-in or sign-up anywhere", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Investigate what your agents do." })).toBeVisible();
  await expect(page.getByTestId("execution-preview")).toHaveAttribute("data-example", "true");
  await expect(page.getByTestId("integration-openhands-cloud")).toContainText("Experimental");
  for (const id of ["openhands-self-hosted", "goose", "openclaw"]) await expect(page.getByTestId(`integration-${id}`)).toContainText("Planned");
  await expect(page.getByTestId("follow-x")).toHaveCount(0);
  await expect(page.getByText(/Log in|Sign up|Create an account|Sign in/)).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByText(/Transactions|Wallets|Blocks/)).toHaveCount(0);
  await page.getByRole("banner").getByRole("link", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto("/");
  await page.getByRole("main").getByRole("link", { name: "Get started" }).first().click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("heading", { name: "Understand what your agents do." })).toBeVisible();
});

test("old account URLs lead into the workspace instead of dead pages", async ({ page }) => {
  for (const p of ["/login", "/signup", "/forgot-password", "/reset-password?token=x"]) {
    await page.goto(p);
    expect(new URL(page.url()).pathname, p).toBe("/app");
  }
  await page.goto("/onboarding");
  expect(new URL(page.url()).pathname).toBe("/app/connect");
  for (const p of ["/api/auth/google/start", "/api/test/outbox?to=a@example.com"]) expect((await page.request.get(p)).status(), p).toBe(404);
});

test("every workspace page opens directly without an account, and reading stores nothing", async ({ page, context }) => {
  for (const p of ["/app", "/app/investigations", "/app/agents", "/app/activity", "/app/signals", "/app/connect", "/app/settings"]) {
    const res = await page.goto(p);
    expect(res!.status(), p).toBe(200);
    expect(new URL(page.url()).pathname, p).toBe(p);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  await expect(page.getByText("Nothing is stored for this browser yet.")).toBeVisible();
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);
  // The example investigation is open to everyone and clearly labelled.
  await page.goto("/app");
  await page.getByTestId("get-started").getByRole("link", { name: "View example" }).click();
  await expect(page.getByTestId("example-banner")).toContainText("not from a real agent");
  await expect(page.getByTestId("findings").locator("li")).toHaveCount(3);
  // Root cause, recommendations and two-way evidence links.
  await expect(page.getByTestId("root-cause")).toContainText("npm test failed at step #5");
  await expect(page.getByTestId("recommendation")).toHaveCount(3);
  await page.getByTestId("root-cause").getByRole("link", { name: "finding f2" }).click();
  await expect(page).toHaveURL(/#f2$/);
  await page.getByTestId("timeline").getByRole("link", { name: "f3" }).first().click();
  await expect(page).toHaveURL(/#f3$/);
  // Unknown ids are plain 404s.
  expect((await page.goto("/app/investigations/inv_doesnotexist"))!.status()).toBe(404);
  expect((await page.goto("/app/agents/agt_doesnotexist"))!.status()).toBe(404);
});

test("connect, verify (failure then success), investigate: the whole workflow without an account", async ({ page, context }) => {
  // Validation.
  await page.goto("/app/connect");
  await page.getByTestId("connect-form").getByRole("button", { name: "Connect and verify" }).click();
  await expect(page.getByText("Paste the API key from OpenHands Cloud.")).toBeVisible();

  // A wrong key: the error shows in the form, nothing is saved, never shown as connected.
  await connect(page, "wrong-key-123", "Wrong key");
  await expect(page.getByTestId("connect-form").getByTestId("verify-failed")).toContainText("OpenHands rejected the API key (HTTP 401).");
  await expect(page).toHaveURL(/\/app\/connect$/);
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);

  // A working key.
  const invPath = await investigated(page);

  // The workspace cookie: random, HttpOnly, never the key.
  const cookie = (await context.cookies()).find((c) => c.name === "solace_workspace")!;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe("Lax");
  expect(cookie.value).not.toContain("e2e-good-key");
  await expect(page.getByRole("heading", { level: 1, name: "Fix failing config writer" })).toBeVisible();
  await expect(page.getByTestId("findings").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("timeline").locator('[data-step-status="failed"]').first()).toBeVisible();
  await page.getByTestId("findings").locator("li").first().getByRole("link", { name: /step #/ }).first().click();
  await expect(page).toHaveURL(/#step-/);

  // Persists across reloads (same browser).
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Fix failing config writer" })).toBeVisible();

  await page.goto("/app");
  const metrics = page.getByTestId("overview-metrics");
  await expect(metrics).toContainText("Agents observed1");
  await expect(metrics).toContainText("Investigations1");
  await expect(metrics).toContainText("Events reconstructed14");
  await expect(metrics).toContainText("Flagged executions1");
  await expect(page.getByTestId("get-started")).toHaveCount(0);

  const nav = page.getByRole("navigation", { name: "Workspace" });
  await nav.getByRole("link", { name: "Investigations" }).click();
  await expect(page.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);
  await page.goto("/app/investigations?severity=low");
  await expect(page.getByText("No investigations match these filters")).toBeVisible();
  await nav.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("agents-table").locator("tbody tr")).toHaveCount(1);
  await nav.getByRole("link", { name: "Signals" }).click();
  await expect(page.getByTestId("signals").locator("li")).toHaveCount(3);
  await page.getByTestId("signals").locator("li").first().getByRole("link", { name: /View evidence/ }).click();
  await expect(page).toHaveURL(new RegExp(`${invPath}#f1$`));
  await nav.getByRole("link", { name: "Activity" }).click();
  for (const t of [/Investigated "Fix failing config writer"/, /Connected "OpenHands Cloud" to OpenHands Cloud/]) await expect(page.getByTestId("activity").getByText(t)).toBeVisible();
  await expect(page.getByTestId("activity").getByText(/Wrong key|Verification failed|Added OpenHands connection/)).toHaveCount(0); // the rejected attempt left no trace
});

test("browsers are isolated: another visitor sees nothing and cannot open this workspace's data", async ({ page, browser }) => {
  const invPath = await investigated(page);
  await page.goto("/app/agents");
  const agentPath = (await page.getByTestId("agents-table").locator('a[href^="/app/agents/agt_"]').first().getAttribute("href"))!;

  const other = await freshPage(browser);
  expect((await other.goto(invPath))!.status()).toBe(404);
  expect((await other.goto(agentPath))!.status()).toBe(404);
  await other.goto("/app/investigations");
  await expect(other.getByText("No investigations yet")).toBeVisible();
  // A forged workspace cookie is just an empty workspace.
  await other.context().addCookies([{ name: "solace_workspace", value: "forged-value-123", url: "http://127.0.0.1:3200" }]);
  expect((await other.goto(invPath))!.status()).toBe(404);
  // A second visitor's own workspace is separate.
  await connect(other, "e2e-empty-key", "Other visitor");
  await expect(other).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await other.goto("/app/agents");
  await expect(other.getByTestId("agents-table").locator("tbody tr")).toHaveCount(1);
  await expect(other.getByTestId("agents-table")).toContainText("Other visitor");
  await other.context().close();
});

test("API keys never reach the browser", async ({ page }) => {
  const key = "e2e-good-key";
  await investigated(page);
  for (const p of ["/app", "/app/agents", "/app/settings", "/app/connect", "/app/activity", new URL(page.url()).pathname]) {
    const html = await (await page.request.get(p)).text();
    expect(html, p).not.toContain(key);
    expect(html, p).not.toMatch(/v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\./); // encrypted form
  }
  const agentHref = (await page.request.get("/app/agents").then((r) => r.text())).match(/\/app\/agents\/agt_[A-Za-z0-9_-]+/)![0];
  const html = await (await page.request.get(agentHref)).text();
  expect(html).not.toContain(key);
});

test("limits: at most 5 agent connections per workspace", async ({ page }) => {
  for (let i = 0; i < 5; i++) {
    await connect(page, "e2e-empty-key", `Agent ${i}`);
    await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  }
  await connect(page, "e2e-empty-key", "Agent 6");
  await expect(page.getByRole("alert").filter({ hasText: "at most 5 agent connections" })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/connect$/);
});

test("an agent with no conversations, removing a connection, and deleting the workspace", async ({ page, context }) => {
  const invPath = await investigated(page);
  await connect(page, "e2e-empty-key", "Empty account");
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await expect(page.getByTestId("verify-ok")).toBeVisible();
  await expect(page.getByText("No conversations in this OpenHands account yet")).toBeVisible();
  await page.getByRole("button", { name: "Remove connection" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove permanently" }).click();
  await expect(page).toHaveURL(/\/app\/agents\?removed=1$/);
  await expect(page.getByTestId("agents-table").locator("tbody tr")).toHaveCount(1);

  await page.goto("/app/settings");
  await page.getByRole("button", { name: "Delete this workspace" }).click();
  await expect(page).toHaveURL(/\/app\?deleted=1$/);
  await expect(page.getByText("This browser's workspace and everything in it were deleted.")).toBeVisible();
  await expect(page.getByTestId("get-started")).toBeVisible();
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);
  expect((await page.goto(invPath))!.status()).toBe(404);
});

test("bug 3: a rejected key saves nothing, shows the error in the form with inputs kept, and a valid key then connects", async ({ page, context }) => {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("Connection name").fill("Retry me");
  await form.getByLabel("OpenHands API key").fill("wrong-key-qa");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  for (let attempt = 0; attempt < 3; attempt++) {
    await form.getByRole("button", { name: "Connect and verify" }).click();
    await expect(form.getByTestId("verify-failed")).toContainText("OpenHands rejected the API key (HTTP 401).");
    await expect(form.getByRole("button", { name: "Connect and verify" })).toBeEnabled();
  }
  await expect(form.getByTestId("verify-failed")).toContainText("Settings > API Keys");
  await expect(page).toHaveURL(/\/app\/connect$/);
  await expect(form.getByLabel("Connection name")).toHaveValue("Retry me");
  await expect(form.getByLabel("OpenHands API key")).toHaveValue("wrong-key-qa");
  await expect(form.getByLabel("Server")).toHaveValue(MOCK_OPENHANDS);
  // Nothing persisted: no workspace cookie, no agent, no activity.
  expect((await context.cookies()).filter((c) => c.name === "solace_workspace")).toEqual([]);
  await page.goto("/app/agents");
  await expect(page.getByText("No agents connected")).toBeVisible();
  await page.goto("/app/activity");
  await expect(page.getByText("No activity yet")).toBeVisible();
  // A valid key connects normally, and that is the only activity.
  await page.goto("/app/connect");
  await form.getByLabel("Connection name").fill("Retry me");
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await expect(page.getByTestId("verify-ok")).toContainText("agent-owner@example.com");
  await page.goto("/app/activity");
  await expect(page.getByTestId("activity").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("activity")).toContainText('Connected "Retry me" to OpenHands Cloud');
});

test("bug 1: removing a connection asks for confirmation, and Cancel keeps it", async ({ page }) => {
  await connect(page, "e2e-good-key", "Keep or remove");
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  const agentUrl = page.url();
  await page.getByRole("button", { name: "Remove connection" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove this connection?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("permanently deletes");
  await expect(dialog).toContainText("encrypted API key");
  await expect(dialog).toContainText("Keep or remove");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  expect(page.url()).toBe(agentUrl);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Keep or remove");
  // Escape also cancels.
  await page.getByRole("button", { name: "Remove connection" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Confirming deletes it.
  await page.getByRole("button", { name: "Remove connection" }).click();
  await dialog.getByRole("button", { name: "Remove permanently" }).click();
  await expect(page).toHaveURL(/\/app\/agents\?removed=1$/);
  await expect(page.getByText("No agents connected")).toBeVisible();
  expect((await page.goto(agentUrl))!.status()).toBe(404);
});

test("QA: a validation error on another field keeps the API key and the typed values", async ({ page }) => {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  // The input stops at 80 characters while typing...
  await form.getByLabel("Connection name").fill("n".repeat(85));
  await expect(form.getByLabel("Connection name")).toHaveValue("n".repeat(80));
  await expect(form.getByText("80/80")).toBeVisible();
  // ...and the server still enforces it (e.g. a client without the limit): drop the attribute to get there.
  const tooLong = "n".repeat(81);
  await form.getByLabel("Connection name").evaluate((el) => el.removeAttribute("maxlength"));
  await form.getByLabel("Connection name").fill(tooLong);
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(form.getByText("Use at most 80 characters.")).toBeVisible();
  await expect(form.getByLabel("OpenHands API key")).toHaveValue("e2e-good-key");
  await expect(form.getByLabel("Connection name")).toHaveValue(tooLong);
  await expect(form.getByLabel("Server")).toHaveValue(MOCK_OPENHANDS);
  // Fix only the name; the key does not need to be pasted again.
  await form.getByLabel("Connection name").fill("Fixed name");
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await expect(page.getByTestId("verify-ok")).toBeVisible();
});

test("QA: connecting shows what is happening while OpenHands is being checked, with real elapsed time", async ({ page }) => {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("OpenHands API key").fill("e2e-slow-key");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  const status = page.getByTestId("connect-progress");
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toContainText("Checking the key with OpenHands Cloud");
  await expect(status).toContainText(/\d+ s/);
  await expect(form.getByRole("button", { name: /Connecting/ })).toBeDisabled();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await expect(page.getByTestId("verify-ok")).toBeVisible();
  // Re-verifying shows the same honest progress.
  await page.getByRole("button", { name: "Verify again" }).click();
  await expect(page.getByTestId("verify-progress")).toContainText("Checking the key with OpenHands Cloud");
  await expect(page.getByTestId("verify-progress")).toBeHidden({ timeout: 30_000 });
});
