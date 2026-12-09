import "server-only";
import { after } from "next/server";
import { logError } from "@/lib/server/logError";

/**
 * Work that must not delay a response: report builds and housekeeping after an ingest request.
 *
 * Inside a request it is scheduled with Next's `after()`, which runs it once the response has been
 * sent (on Vercel, within the same invocation through `waitUntil`, bounded by the function's maximum
 * duration). Outside a request scope (unit tests, scripts) `after()` throws; the work then starts in
 * the background and is tracked so tests can wait for it with `drainDeferredForTests()`.
 *
 * Deferred work must be safe to lose: nothing here is the only path to a result. A report that is not
 * built after ingest is built when its run is next viewed or listed (see `buildPendingRuns`).
 */
const pending = new Set<Promise<void>>();

// Test modes: "hold" makes deferred work wait for releaseDeferredForTests(); "drop" discards it, as when
// an instance stops before its post-response work runs.
let mode: "run" | "hold" | "drop" = "run";
let gate: Promise<void> = Promise.resolve();
let openGate: () => void = () => {};

export function defer(label: string, fn: () => Promise<unknown>): void {
  if (mode === "drop") return;
  const held = mode === "hold" ? gate : null;
  const run = async () => {
    if (held) await held;
    try {
      await fn();
    } catch (e) {
      logError(`[deferred:${label}] failed`, e);
    }
  };
  try {
    after(run);
    return;
  } catch {
    // Not in a request scope.
  }
  const p: Promise<void> = run().finally(() => pending.delete(p));
  pending.add(p);
}

/** Test hook: wait until every deferred task (including ones they start) has finished. */
export async function drainDeferredForTests(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

export function setDeferModeForTests(m: "run" | "hold" | "drop"): void {
  mode = m;
  if (m === "hold") gate = new Promise<void>((r) => (openGate = r));
  else openGate();
}

export function releaseDeferredForTests(): void {
  openGate();
}
