import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test, expect } from "./fixtures";
import { SDK_INSTALL_COMMAND, TUTORIAL_URL } from "../src/lib/ingest/sdkRelease";

/**
 * The Python SDK tutorial (docs/tutorials/python-sdk.md), end to end: its example agent
 * (sdk/python/examples/trip_planner/agent.py, unchanged) sends both runs to a local production build
 * with ingestion enabled, and the investigation shows what the tutorial and the video describe.
 * If this test fails, the tutorial is wrong.
 */
test.describe.configure({ mode: "serial" });

const AGENT = join(process.cwd(), "sdk/python/examples/trip_planner/agent.py");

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

/** Run the agent as a reader would, with the SDK importable as if pip-installed. Returns stdout and the exit code. */
function runAgent(bin: string, key: string, args: string[] = []): { out: string; code: number } {
  const env = { ...process.env, SOLACE_INGEST_KEY: key, SOLACE_ENDPOINT: "http://127.0.0.1:3200", PYTHONPATH: join(process.cwd(), "sdk/python/src"), PYTHONDONTWRITEBYTECODE: "1" };
  try {
    return { out: execFileSync(bin, [AGENT, ...args], { env, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; status?: number };
    return { out: err.stdout ?? "", code: err.status ?? -1 };
  }
}

const deliveryReport = (out: string) => JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1));

test("the tutorial's agent: both runs delivered, and the failed run investigated as documented", async ({ page }) => {
  const bin = python();
  test.skip(!bin, "Python 3.9+ is not available");

  // Step 4 of the guide: start a workspace and create a key.
  await page.goto("/app/sdk");
  await page.getByRole("button", { name: "Start a workspace" }).click();
  const form = page.getByTestId("create-key-form");
  await form.getByLabel("Key name").fill("trip-planner");
  await form.getByRole("button", { name: "Create key" }).click();
  const key = (await page.getByTestId("new-key-value").first().textContent())!;
  expect(key).toMatch(/^solace_ik_[A-Za-z0-9_-]{43}$/);
  // The SDK page's quickstart shows the same install command as the README and the tutorial.
  await expect(page.locator("main")).toContainText(SDK_INSTALL_COMMAND);
  await expect(page.getByTestId("quickstart-powershell")).toContainText('$env:SOLACE_INGEST_KEY = "solace_ik_..."');
  await expect(page.getByRole("link", { name: "the Python SDK tutorial" })).toHaveAttribute("href", TUTORIAL_URL);

  // Step 7: the outputs printed in the guide, the example README and the video.
  const failed = runAgent(bin!, key);
  expect(failed.out).toContain("Booking failed: The card issuer declined the payment.");
  expect(deliveryReport(failed.out)).toEqual({ flush: { delivered: 12, pending: 0, dropped: 0 }, sent: 12, delivery_retries: 0, dropped: 0, last_error: null });
  expect(failed.code).toBe(0);
  const happy = runAgent(bin!, key, ["--happy"]);
  expect(happy.out).toContain("Trip booked.");
  expect(deliveryReport(happy.out).flush).toEqual({ delivered: 12, pending: 0, dropped: 0 });
  expect(happy.code).toBe(0);

  // Step 8: the runs table and the investigation.
  await page.goto("/app/sdk");
  const rows = page.getByTestId("run-row").filter({ hasText: "plan a weekend in Lisbon" });
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Ended (failed)" })).toContainText("12");
  await expect(rows.filter({ hasText: "Ended (failed)" })).toContainText("complete");
  await expect(rows.filter({ hasText: "Ended (succeeded)" })).toHaveCount(1);
  await rows.filter({ hasText: "Ended (failed)" }).getByRole("link", { name: "Open" }).click();

  const main = page.locator("main");
  await expect(main).toContainText("Python SDK (experimental)");
  await expect(main).toContainText(
    "The run ended with an error (BookingFailed). Probable cause: POST https://booking.example/v1/bookings failed (tool error) and was not resolved. Recovered: the get_weather call after 1 failed attempt. 5 tool calls, 2 failed.",
  );
  await expect(main).toContainText("medium confidence");
  const findings = page.getByTestId("findings");
  await expect(main).toContainText("Findings (3)");
  await expect(findings).toContainText("Run ended with an error");
  await expect(findings).toContainText("Unresolved failure");
  await expect(findings).toContainText("BookingDeclined CARD_DECLINED");
  await expect(findings).toContainText("Recovered failure");
  await expect(findings).toContainText("identical retry");

  const timeline = page.getByTestId("timeline");
  await timeline.locator("details").evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  await expect(timeline).toContainText("ConnectionError - weather.example: connection reset while fetching Lisbon");
  await expect(timeline).toContainText("Retry of #0");
  await expect(timeline).toContainText("{'args': ('Lisbon',), 'kwargs': {}}");
  await expect(timeline).toContainText("Weekend in Lisbon, forecast sunny, staying at Old Town Inn. Draft an itinerary.");
  await expect(timeline).toContainText("BookingDeclined CARD_DECLINED - The card issuer declined the payment.");
  await expect(timeline).toContainText("BookingFailed: The card issuer declined the payment.");
  await expect(main).toContainText("Not captured: messages.");
});

test("the tutorial's troubleshooting: no key, and a refused key, are reported as documented", async () => {
  const bin = python();
  test.skip(!bin, "Python 3.9+ is not available");
  const none = runAgent(bin!, "");
  expect(none.out).toContain("Nothing was sent: the SDK is disabled because SOLACE_INGEST_KEY is not set.");
  expect(none.code).toBe(1);
  const refused = runAgent(bin!, `solace_ik_${"A".repeat(43)}`);
  const report = deliveryReport(refused.out);
  expect(report.flush).toEqual({ delivered: 0, pending: 0, dropped: 12 });
  expect(report.last_error).toMatch(/^auth: 401 UNAUTHENTICATED The ingestion key was refused: it is missing, mistyped or revoked, or its workspace no longer exists\./);
  expect(refused.code).toBe(1);
});
