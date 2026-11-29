"use client";
import { useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import { rpcSourceLabel, type NetworkId } from "@/config/chains";
import { cx } from "./primitives";

export type LiveState = "connecting" | "live" | "updating" | "stale" | "paused" | "unavailable";

/**
 * Freshness of a polled live view, decided only from what the client actually observed:
 * - connecting: no response yet
 * - live: last refresh succeeded within the expected interval
 * - updating: a refresh is in flight while the previous data stays visible
 * - stale: data is shown but the latest refresh failed or is overdue; it is not current
 * - paused: polling stopped by the user
 * - unavailable: no data could be loaded
 */
export function liveState(s: { hasData: boolean; error: boolean; refreshing: boolean; updatedAt: number | null; pollMs?: number; paused?: boolean; now: number }): LiveState {
  if (!s.hasData) return s.error ? "unavailable" : "connecting";
  if (s.error) return "stale";
  if (s.paused) return "paused";
  if (s.pollMs && s.updatedAt !== null && s.now - s.updatedAt > s.pollMs * 3 + 5_000) return "stale";
  return s.refreshing ? "updating" : "live";
}

const TEXT: Record<LiveState, { label: string; dot: string; cls: string }> = {
  connecting: { label: "Connecting", dot: "bg-ink-3 animate-pulse", cls: "text-ink-3" },
  live: { label: "Live", dot: "bg-accent", cls: "text-accent-text" },
  updating: { label: "Live", dot: "bg-accent animate-pulse", cls: "text-accent-text" },
  stale: { label: "Stale", dot: "bg-warn", cls: "text-warn" },
  paused: { label: "Paused", dot: "bg-ink-3", cls: "text-ink-2" },
  unavailable: { label: "Unavailable", dot: "bg-danger", cls: "text-danger" },
};

/** Why the primary RPC was bypassed, in plain words. Codes come from the API's typed errors. */
export function fallbackReasonText(code: string): string {
  if (code === "TIMEOUT") return "did not respond in time";
  if (code === "RATE_LIMITED") return "was rate limiting requests";
  return "could not be reached or returned an error";
}

/**
 * Age reference for "Updated …": the earlier of when this view received the data and when the server
 * retrieved it (it may have been served from a short server cache). If the clocks disagree, the earlier
 * time wins, so data is never presented as fresher than it is.
 */
export function dataTime(updatedAt: number | null, fetchedAt?: string | null): number | null {
  if (updatedAt === null) return null;
  const server = fetchedAt ? Date.parse(fetchedAt) : Number.NaN;
  return Number.isFinite(server) ? Math.min(updatedAt, server) : updatedAt;
}

function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** Compact freshness line for live chain views: state, last successful update, source, and retry when it matters. */
export function LiveStatus({
  network,
  host,
  fallbackReason,
  fetchedAt,
  updatedAt,
  refreshing,
  error,
  hasData,
  pollMs,
  paused,
  onRetry,
  testId,
  errorShownAbove,
}: {
  network: NetworkId;
  host?: string | null;
  /** Set when a fallback RPC served the data: the primary's error code. */
  fallbackReason?: string | null;
  /** Server retrieval time from the response (ISO). */
  fetchedAt?: string | null;
  updatedAt: number | null;
  refreshing: boolean;
  error: { message: string; code: string } | null;
  hasData: boolean;
  pollMs?: number;
  paused?: boolean;
  onRetry?: () => void;
  testId?: string;
  /**
   * The same failure is already reported, with its Retry, by a status line above (e.g. one rate limit
   * hitting two requests on a page). This line then keeps its state but points there instead of
   * repeating the message, and offers no second Retry.
   */
  errorShownAbove?: boolean;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // Client-only clock, as in TimeAgo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const state = liveState({ hasData, error: !!error, refreshing, updatedAt, pollMs, paused, now: now ?? updatedAt ?? 0 });
  const dataAt = dataTime(updatedAt, fetchedAt);
  const t = TEXT[state];
  const src = host ? rpcSourceLabel(network, host) : null;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3"
      data-testid={testId}
      data-state={state}
      data-source={hasData ? (fallbackReason ? "fallback" : "primary") : undefined}
      role="status"
      aria-live="polite"
    >
      <span className={cx("inline-flex items-center gap-1.5 font-medium", t.cls)}>
        <span className={cx("size-2 rounded-full", t.dot)} aria-hidden />
        {t.label}
      </span>
      {dataAt !== null && now !== null && (
        <span className="tabular" title={fetchedAt ? `Retrieved by the server at ${new Date(fetchedAt).toLocaleString()}` : undefined}>
          Updated {ago(now - dataAt)}
        </span>
      )}
      {state === "stale" && (
        <span>{error ? (errorShownAbove ? "Refresh failed (see the status above)." : `Refresh failed: ${error.message}`) : "Refresh overdue."} Values below are not current.</span>
      )}
      {state === "unavailable" && error && <span>{errorShownAbove ? "Could not be loaded (see the status above)." : error.message}</span>}
      {src && fallbackReason ? (
        <span className="min-w-0 font-medium text-warn" title={host ?? undefined}>
          · Fallback source: {host}. The primary RPC {fallbackReasonText(fallbackReason)}.
        </span>
      ) : (
        src && (
          <span className={cx("min-w-0 truncate", !src.official && "font-medium text-warn")} title={host ?? undefined}>
            · {src.official ? host : `${src.label}: ${host}`}
          </span>
        )
      )}
      {onRetry && !(errorShownAbove && error) && (state === "stale" || state === "unavailable") && (
        <button onClick={onRetry} className="inline-flex items-center gap-1 rounded px-1 font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
          <RotateCw className="size-3" strokeWidth={1.75} aria-hidden /> Retry
        </button>
      )}
    </div>
  );
}
