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
  fetchedAt,
  updatedAt,
  refreshing,
  error,
  hasData,
  pollMs,
  paused,
  onRetry,
  testId,
}: {
  network: NetworkId;
  host?: string | null;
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
  const t = TEXT[state];
  const src = host ? rpcSourceLabel(network, host) : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3" data-testid={testId} data-state={state} role="status" aria-live="polite">
      <span className={cx("inline-flex items-center gap-1.5 font-medium", t.cls)}>
        <span className={cx("size-2 rounded-full", t.dot)} aria-hidden />
        {t.label}
      </span>
      {updatedAt !== null && now !== null && (
        <span className="tabular" title={fetchedAt ? `Retrieved by the server at ${new Date(fetchedAt).toLocaleString()}` : undefined}>
          Updated {ago(now - updatedAt)}
        </span>
      )}
      {state === "stale" && <span>{error ? `Refresh failed: ${error.message}` : "Refresh overdue."} Values below are not current.</span>}
      {state === "unavailable" && error && <span>{error.message}</span>}
      {src && (
        <span className={cx("min-w-0 truncate", !src.official && "font-medium text-warn")} title={host ?? undefined}>
          · {src.official ? host : `${src.label}: ${host}`}
        </span>
      )}
      {onRetry && (state === "stale" || state === "unavailable") && (
        <button onClick={onRetry} className="inline-flex items-center gap-1 rounded px-1 font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
          <RotateCw className="size-3" strokeWidth={1.75} aria-hidden /> Retry
        </button>
      )}
    </div>
  );
}
