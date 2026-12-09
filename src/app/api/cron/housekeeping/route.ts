import { timingSafeEqual } from "node:crypto";
import { sha256 } from "@/lib/security/crypto";
import { maybeRunHousekeeping, runHousekeeping, type HousekeepingResult } from "@/lib/ingest/retention";
import { DatabaseNotConfigured } from "@/lib/db";
import { logError } from "@/lib/server/logError";

/**
 * Scheduled retention housekeeping, called once a day by a Vercel Cron Job (vercel.json), so expired
 * agent investigations, SDK data and workspaces are physically deleted even when Solace receives no
 * traffic. (They are unreachable from the moment they expire either way: reads filter on expiry.)
 *
 * - With `CRON_SECRET` set in the project, Vercel sends it as `Authorization: Bearer ...`; a request
 *   carrying it drains the whole backlog, run after run, within this function's time limit.
 * - Without it, or for any other caller, this does exactly what any page load already does: the
 *   throttled opportunistic run (at most once per 10 minutes per instance). That keeps the daily job
 *   working without a new secret, and gives an anonymous caller nothing a page view does not.
 * Housekeeping deletes only data past its retention, so running it more often is harmless.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DRAIN_MS = 45_000;

function authorised(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization");
  if (!secret || !header) return false;
  // Compare digests (equal length) in constant time.
  return timingSafeEqual(Buffer.from(sha256(header)), Buffer.from(sha256(`Bearer ${secret}`)));
}

const sum = (r: HousekeepingResult) => r.workspaces + r.events + r.runs + r.reports + r.cases;

export async function GET(req: Request) {
  try {
    if (!authorised(req)) {
      await maybeRunHousekeeping();
      return Response.json({ ok: true, mode: "opportunistic" }, { headers: { "cache-control": "no-store" } });
    }
    const started = Date.now();
    const total: HousekeepingResult = { workspaces: 0, events: 0, runs: 0, reports: 0, cases: 0 };
    let runs = 0;
    for (;;) {
      const r = await runHousekeeping();
      runs++;
      for (const k of Object.keys(total) as (keyof HousekeepingResult)[]) total[k] += r[k];
      // A run that deleted nothing means nothing is due; otherwise go on until the backlog is gone.
      if (sum(r) === 0 || Date.now() - started > DRAIN_MS) break;
    }
    return Response.json({ ok: true, mode: "scheduled", runs, deleted: total, drained: Date.now() - started <= DRAIN_MS }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return Response.json({ ok: false, error: "no database configured" }, { status: 503 });
    logError("[cron housekeeping] failed", e);
    return Response.json({ ok: false }, { status: 500 });
  }
}
