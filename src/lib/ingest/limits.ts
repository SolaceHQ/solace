/**
 * Ingestion limits. PROVISIONAL: sized for an invite-only experimental beta on Vercel Hobby and a
 * free Neon database. The Vercel numbers they are derived from were checked against Vercel's
 * published Hobby limits (2026-12); the Neon free-plan storage and compute limits have NOT been
 * verified. Every value can be overridden with an environment variable, and none may be treated as
 * valid for production until both providers' limits and plans are confirmed (docs/ingestion.md).
 */
const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export function ingestLimits() {
  return {
    /** Request body (Vercel's own function limit is 4.5 MB). */
    maxBodyBytes: num("SOLACE_INGEST_MAX_BODY_BYTES", 512_000),
    maxEventsPerBatch: num("SOLACE_INGEST_MAX_BATCH", 200),
    /** One event, serialised. */
    maxEventBytes: num("SOLACE_INGEST_MAX_EVENT_BYTES", 32_768),
    maxEventsPerRun: num("SOLACE_INGEST_MAX_RUN_EVENTS", 2_000),
    /** Raw events stored per workspace (within retention). */
    workspaceMaxEvents: num("SOLACE_INGEST_WORKSPACE_EVENTS", 10_000),
    workspaceMaxBytes: num("SOLACE_INGEST_WORKSPACE_BYTES", 10_000_000),
    workspaceDailyRequests: num("SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS", 2_000),
    /** Burst limit per key, per server instance. */
    keyRequestsPerMinute: num("SOLACE_INGEST_KEY_RPM", 60),
    /** Ingest requests across all workspaces per calendar month (UTC); then ingestion pauses. */
    globalMonthlyRequests: num("SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS", 500_000),
    /** Raw events stored across all workspaces; then new events are refused (storage ceiling). */
    globalMaxEvents: num("SOLACE_INGEST_GLOBAL_EVENTS", 400_000),
    /** Raw events are deleted this long after they were received. Reports stay with the workspace. */
    retentionDays: num("SOLACE_INGEST_RETENTION_DAYS", 14),
    /** Events for an ended run are accepted this long after its end arrived, then refused (RUN_CLOSED). */
    lateGraceHours: num("SOLACE_INGEST_LATE_GRACE_HOURS", 24),
    /** Accepted event timestamps: at most this far in the past / future of the server clock. */
    maxPastDays: 7,
    maxFutureHours: 24,
    /** Timestamps further ahead of the server clock than this are reported as clock skew. */
    skewMinutes: 5,
    minFlushIntervalMs: num("SOLACE_INGEST_MIN_FLUSH_MS", 10_000),
    maxActiveKeys: num("SOLACE_INGEST_MAX_KEYS", 5),
    /** A run with no end and no event for this long shows as "no end event received". */
    staleRunMinutes: 60,
    /** A stale report is rebuilt at most this often per run. */
    rebuildMinSeconds: 60,
  };
}
export type IngestLimits = ReturnType<typeof ingestLimits>;
