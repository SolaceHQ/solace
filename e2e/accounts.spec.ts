import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/**
 * Public site, accounts, onboarding and the agent workspace, end to end against a production build:
 * in-memory Postgres (PGlite), the test outbox for reset emails, and the mock OpenHands API served by
 * e2e/mock-rpc.ts ("e2e-good-key" works, "e2e-empty-key" has no conversations, anything else is rejected).
 */
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 15_000 });

const MOCK_OPENHANDS = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
const PASSWORD = "correct horse battery";
let n = 0;
const email = (tag: string) => `${tag}-${Date.now()}-${n++}@example.com`;

async function signup(page: Page, address: string, password = PASSWORD) {
  await page.goto("/signup");
  await page.getByLabel("Email").fill(address);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  // Generous: the first request opens the embedded database and hashes the password (scrypt).
  await expect(page).toHaveURL(/\/onboarding$/, { timeout: 20_000 });
}

async function login(page: Page, address: string, password = PASSWORD) {
  await page.getByLabel("Email").fill(address);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

async function connect(page: Page, key: string) {
  const form = page.getByTestId("connect-form");
  await form.getByLabel("OpenHands API key").fill(key);
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
}

/** Sign up and complete onboarding with a working agent and one investigation. */
async function onboardedUser(page: Page) {
  const address = email("ws");
  await signup(page, address);
  await page.getByRole("button", { name: "Connect an agent" }).click();
  await connect(page, "e2e-good-key");
  await expect(page.getByTestId("verify-ok")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
  return address;
}

test("landing page: hero, honest example, capabilities, integration statuses, no invented X link", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Investigate what your agents do." })).toBeVisible();
  await expect(page.getByText("Reconstruct executions, trace actions, and uncover failures, anomalies, and unexpected behaviour.")).toBeVisible();
  const preview = page.getByTestId("execution-preview");
  await expect(preview).toHaveAttribute("data-example", "true");
  await expect(preview.getByText(/Example execution, for illustration/)).toBeVisible();
  for (const c of ["Execution tracing", "Anomaly detection", "Tool & action analysis", "Evidence-backed reports"]) await expect(page.getByRole("heading", { name: c })).toBeVisible();
  await expect(page.getByTestId("integration-openhands-cloud")).toContainText("Experimental");
  for (const id of ["openhands-self-hosted", "goose", "openclaw"]) await expect(page.getByTestId(`integration-${id}`)).toContainText("Planned");
  await expect(page.getByText(/Available/)).toHaveCount(0);
  // NEXT_PUBLIC_SOLACE_X_URL is not set: the call to action stays hidden.
  await expect(page.getByTestId("follow-x")).toHaveCount(0);
  // No blockchain navigation in the main navigation.
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const l of ["Product", "Agents", "Resources", "Pricing"]) await expect(nav.getByText(l, { exact: true })).toBeVisible();
  await expect(nav.getByText(/Transactions|Wallets|Blocks/)).toHaveCount(0);
  await nav.getByRole("button", { name: "Resources" }).click();
  await expect(nav.getByRole("link", { name: /On-chain tools/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("banner").getByRole("link", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/");
  await page.getByRole("main").getByRole("link", { name: "Get started" }).first().click();
  await expect(page).toHaveURL(/\/signup$/);
  await page.goto("/pricing");
  await expect(page.getByRole("heading", { name: "Pricing has not been published yet." })).toBeVisible();
});

test("protected pages send visitors to log in and back", async ({ page }) => {
  for (const p of ["/app", "/app/investigations", "/app/agents", "/app/signals", "/onboarding"]) {
    await page.goto(p);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(p).replace(/%/g, "%")}$`));
  }
});

test("sign up: validation, duplicate email, and onboarding welcome", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByLabel("Password").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await expect(page.getByText("Use at least 10 characters.")).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue("not-an-email");

  const address = email("dup");
  await signup(page, address);
  await expect(page.getByRole("heading", { name: "Welcome to Solace. Let's connect your first agent." })).toBeVisible();
  // Incomplete onboarding keeps the workspace closed.
  await page.goto("/app");
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\?signedOut=1$/);
  await expect(page.getByText("You have been signed out.")).toBeVisible();

  await page.goto("/signup");
  await page.getByLabel("Email").fill(address.toUpperCase());
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("An account with this email already exists. Log in instead.")).toBeVisible();
});

test("onboarding: failed verification with troubleshooting, retry, resume after sign-in, first investigation", async ({ page }) => {
  const address = email("onb");
  await signup(page, address);
  await page.getByRole("button", { name: "Connect an agent" }).click();
  await expect(page.getByRole("heading", { name: "Connect your agent" })).toBeVisible();
  await expect(page.getByText("What Solace can access")).toBeVisible();
  for (const planned of ["Goose", "OpenClaw"]) await expect(page.getByText(planned, { exact: true })).toBeVisible();

  // Required fields.
  await page.getByTestId("connect-form").getByRole("button", { name: "Connect and verify" }).click();
  await expect(page.getByText("Paste the API key from OpenHands Cloud.")).toBeVisible();

  // A wrong key is a failed connection with troubleshooting, never "connected".
  await connect(page, "wrong-key-123");
  await expect(page.getByTestId("verify-failed")).toContainText("OpenHands rejected the API key (HTTP 401).");
  await expect(page.getByTestId("verify-failed")).toContainText("Settings > API Keys");
  await expect(page.getByTestId("verify-ok")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("verify-failed")).toBeVisible();

  // Resumable: sign out and back in returns to the same step.
  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page, address);
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Verify the connection" })).toBeVisible();

  await page.getByRole("button", { name: "Use a different key" }).click();
  await connect(page, "e2e-good-key");
  await expect(page.getByTestId("verify-ok")).toContainText("agent-owner@example.com");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Investigate your first execution" })).toBeVisible();
  const conv = page.getByTestId("conversations");
  await expect(conv).toContainText("Fix failing config writer");
  await conv.getByRole("button", { name: "Investigate" }).click();

  // The investigation: identity, summary, findings tied to evidence, timeline with failures and retries.
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
  await expect(page.getByRole("heading", { level: 1, name: "Fix failing config writer" })).toBeVisible();
  await expect(page.getByText("Execution: error")).toBeVisible();
  const findings = page.getByTestId("findings");
  await expect(findings.locator("li")).toHaveCount(5);
  await expect(findings.locator("li").first()).toContainText("high");
  await expect(findings.getByText(/confidence/).first()).toBeVisible();
  const timeline = page.getByTestId("timeline");
  await expect(timeline.locator('[data-step-status="failed"]').first()).toBeVisible();
  await expect(timeline.getByRole("link", { name: /Retry of #/ }).first()).toBeVisible();
  await findings.locator("li").first().getByRole("link", { name: /step #/ }).first().click();
  await expect(page).toHaveURL(/#step-/);
  await expect(page.getByText("Limitations")).toBeVisible();

  // Onboarding is complete; the workspace opens with real data.
  await page.goto("/onboarding");
  await expect(page).toHaveURL(/\/app$/);
  const metrics = page.getByTestId("overview-metrics");
  await expect(metrics).toContainText("Agents observed1");
  await expect(metrics).toContainText("Investigations1");
  await expect(metrics).toContainText("Events reconstructed14");
  await expect(metrics).toContainText("Flagged executions1");
  await expect(page.getByTestId("execution-preview")).toHaveAttribute("data-example", "false");
});

test("workspace: investigations filters, agents, activity, signals, settings, logout", async ({ page }) => {
  const address = await onboardedUser(page);
  const nav = page.getByRole("navigation", { name: "Workspace" });
  for (const l of ["Overview", "Investigations", "Agents", "Activity", "Signals"]) await expect(nav.getByRole("link", { name: l })).toBeVisible();

  await nav.getByRole("link", { name: "Investigations" }).click();
  await expect(page.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("Search investigations").fill("nothing like this");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("No investigations match these filters")).toBeVisible();
  await page.goto("/app/investigations?severity=high");
  await expect(page.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);
  await page.goto("/app/investigations?status=failed");
  await expect(page.getByText("No investigations match these filters")).toBeVisible();

  await nav.getByRole("link", { name: "Agents" }).click();
  const row = page.getByTestId("agents-table").locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Connected");
  await expect(row.locator("td").nth(3)).toHaveText("1");
  await expect(row.locator("td").nth(5)).toHaveText("5");

  await nav.getByRole("link", { name: "Signals" }).click();
  const signals = page.getByTestId("signals").locator("li");
  await expect(signals).toHaveCount(5);
  await signals.first().getByRole("link", { name: /View evidence/ }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_[^#]+#f/);

  await nav.getByRole("link", { name: "Activity" }).click();
  const activity = page.getByTestId("activity");
  for (const t of [/Investigated "Fix failing config writer"/, /Verified OpenHands connection/, /Added OpenHands connection/, /Account created/]) await expect(activity.getByText(t)).toBeVisible();

  await page.goto("/app/investigations/example");
  await expect(page.getByTestId("example-banner")).toContainText("not from a real agent");

  await page.goto("/app/settings");
  await expect(page.getByText(address)).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signedOut=1$/);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);
});

test("agent with no conversations and removal of a connection", async ({ page }) => {
  await onboardedUser(page);
  await page.goto("/app/connect");
  await page.getByTestId("connect-form").getByLabel("Connection name").fill("Empty account");
  await connect(page, "e2e-empty-key");
  await expect(page).toHaveURL(/\/app\/agents\/agt_/);
  await expect(page.getByTestId("verify-ok")).toBeVisible();
  await expect(page.getByText("No conversations in this OpenHands account yet")).toBeVisible();
  await page.getByRole("button", { name: "Remove connection" }).click();
  await expect(page).toHaveURL(/\/app\/agents\?removed=1$/);
  await expect(page.getByText("The connection and its stored API key were removed.")).toBeVisible();
  await expect(page.getByTestId("agents-table").locator("tbody tr")).toHaveCount(1);
});

test("log in: wrong password, then return to the requested page", async ({ page }) => {
  const address = await onboardedUser(page);
  await page.goto("/app/settings");
  await page.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();

  await page.goto("/app/signals");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Fsignals$/);
  await login(page, address, "not the password");
  await expect(page.getByRole("alert").filter({ hasText: "The email or password is incorrect." })).toBeVisible();
  await login(page, address);
  await expect(page).toHaveURL(/\/app\/signals$/);
  // Signed-in visitors are not shown the login page, and the public site offers the workspace.
  await page.goto("/login");
  await expect(page).toHaveURL(/\/app$/);
  await page.goto("/");
  await expect(page.getByRole("banner").getByRole("link", { name: "Open workspace" })).toBeVisible();
});

test("password recovery: reset link, mismatch, new password, single use", async ({ page, request }) => {
  const address = email("reset");
  await signup(page, address);
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email").fill(address);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "a reset link is on its way" })).toBeVisible();

  const mail = await (await request.get(`/api/test/outbox?to=${encodeURIComponent(address)}`)).json();
  const link = new URL(mail.text.match(/https?:\/\/\S+reset-password\?token=\S+/)[0]);
  await page.goto(`${link.pathname}${link.search}`);
  await page.getByLabel("New password", { exact: true }).fill("a brand new password");
  await page.getByLabel("Confirm new password").fill("something else entirely");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("The passwords do not match.")).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("a brand new password");
  await page.getByLabel("Confirm new password").fill("a brand new password");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/\/login\?reset=1$/);

  await login(page, address);
  await expect(page.getByRole("alert").filter({ hasText: "The email or password is incorrect." })).toBeVisible();
  await login(page, address, "a brand new password");
  await expect(page).toHaveURL(/\/onboarding$/);

  await page.goto(`${link.pathname}${link.search}`);
  await page.getByLabel("New password", { exact: true }).fill("yet another password");
  await page.getByLabel("Confirm new password").fill("yet another password");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "already been used" })).toBeVisible();

  // Unknown emails get the same answer (no account discovery).
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email("nobody"));
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "a reset link is on its way" })).toBeVisible();
});

test("the test outbox reveals nothing for other addresses; Google sign-in is hidden when not configured", async ({ page, request }) => {
  expect((await request.get("/api/test/outbox?to=nobody@example.com")).status()).toBe(404);
  await page.goto("/login");
  await expect(page.getByText("Continue with Google")).toHaveCount(0);
  await page.goto("/api/auth/google/start");
  await expect(page).toHaveURL(/\/login\?error=google-unavailable$/);
  await expect(page.getByRole("alert").filter({ hasText: "Google sign-in is not configured" })).toBeVisible();
});
