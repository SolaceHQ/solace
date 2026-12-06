"use client";
import { useEffect, useState } from "react";

const utcFmt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
/** The browser's own time zone (no timeZone option), with its name, e.g. "7 Dec 2026, 18:30 GMT+1". */
const localFmt = () => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });

/** "1 h 05 min" style remaining time; "less than a minute" under 60 s. */
export function remaining(ms: number): string {
  if (ms <= 0) return "now";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "less than a minute";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

/**
 * When a saved investigation is deleted: the exact time and a countdown that updates every 30 seconds.
 * Stored and sent in UTC. The server renders UTC (it cannot know the visitor's time zone); once in the
 * browser the time is shown in the visitor's local time zone, named, and the browser's clock drives the
 * countdown. The first browser render repeats the server's text (UTC, server clock `now`), so there is no
 * hydration mismatch. At zero it says the investigation has expired; the server no longer serves it.
 */
export function CaseExpiry({ expiresAt, now, compact = false }: { expiresAt: string; now: number; compact?: boolean }) {
  const [t, setT] = useState(now);
  const [local, setLocal] = useState(false);
  useEffect(() => {
    const tick = () => setT(Date.now());
    const first = setTimeout(() => {
      tick();
      setLocal(true);
    }, 0);
    const i = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(i);
    };
  }, []);
  const d = new Date(expiresAt);
  const left = d.getTime() - t;
  const at = (
    <time dateTime={expiresAt} title={`${expiresAt} (UTC)`} data-local={local ? "true" : "false"}>
      {local ? localFmt().format(d) : `${utcFmt.format(d)} UTC`}
    </time>
  );
  if (left <= 0) return <span data-testid="case-expiry" data-expired="true">Expired at {at}: this investigation has been deleted.</span>;
  return (
    <span data-testid="case-expiry">
      {compact ? "Deleted" : "Deleted automatically"} at {at} (in <span data-testid="case-countdown">{remaining(left)}</span>)
    </span>
  );
}
