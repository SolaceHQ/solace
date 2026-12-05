/**
 * Ingestion limits. PROVISIONAL and deliberately conservative: the defaults are the owner-approved
 * initial limits of the invite-only beta (2026-12-04: 3 to 5 invited workspaces, 30,000 requests a
 * month, 25,000 stored events, 500 requests per workspace per day, 3 active keys per workspace),
 * sized for Vercel Hobby and a free Neon database. They apply when no override is set. The Vercel numbers they are derived from were checked against Vercel's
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
    /** Nesting depth of a request body (the contract needs 4; deeper bodies are refused before any recursive work). */
    maxDepth: 8,
    /** Raw events stored per workspace (within retention). */
    workspaceMaxEvents: num("SOLACE_INGEST_WORKSPACE_EVENTS", 5_000),
    workspaceMaxBytes: num("SOLACE_INGEST_WORKSPACE_BYTES", 5_000_000),
    workspaceDailyRequests: num("SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS", 500),
    /** Burst limit per key, per server instance. */
    keyRequestsPerMinute: num("SOLACE_INGEST_KEY_RPM", 30),
    /**
     * Before any key lookup, per client (per server instance): all requests, and failed
     * authentications. Bounds what requests with invalid keys can cost. When the deployment cannot
     * tell clients apart, all clients share one bucket with 10 times these limits.
     */
    clientRequestsPerMinute: num("SOLACE_INGEST_CLIENT_RPM", 120),
    authFailuresPer10Minutes: num("SOLACE_INGEST_AUTH_FAILURES", 20),
    /**
     * Authenticated ingest requests across all workspaces per calendar month (UTC), within each
     * workspace's daily quota; then ingestion pauses. 3% of Vercel Hobby's invocations, kept low to
     * protect Hobby's 4 active CPU-hours a month, which the whole site shares.
     */
    globalMonthlyRequests: num("SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS", 30_000),
    /** Raw events stored across all workspaces (5 workspaces x 5,000); then new events are refused (storage ceiling). */
    globalMaxEvents: num("SOLACE_INGEST_GLOBAL_EVENTS", 25_000),
    /** Raw event bytes stored across all workspaces (5 x the per-workspace bytes); then new events are refused. */
    globalMaxBytes: num("SOLACE_INGEST_GLOBAL_BYTES", 25_000_000),
    /** Self-serve admissions per UTC day (durable counter), and admitted workspaces at once. */
    dailyAdmissions: num("SOLACE_INGEST_DAILY_ADMISSIONS", 25),
    maxAdmittedWorkspaces: num("SOLACE_INGEST_MAX_WORKSPACES", 100),
    /** Raw events are deleted this long after they were received. Reports stay with the workspace. */
    retentionDays: num("SOLACE_INGEST_RETENTION_DAYS", 7),
    /** SDK investigation reports are deleted this long after they were first built (configurable, 30 days initially). */
    reportRetentionDays: num("SOLACE_SDK_REPORT_RETENTION_DAYS", 30),
    /** Events for an ended run are accepted this long after its end arrived, then refused (RUN_CLOSED). */
    lateGraceHours: num("SOLACE_INGEST_LATE_GRACE_HOURS", 24),
    /** Accepted event timestamps: at most this far in the past / future of the server clock. */
    maxPastDays: 7,
    maxFutureHours: 24,
    /** Timestamps further ahead of the server clock than this are reported as clock skew. */
    skewMinutes: 5,
    minFlushIntervalMs: num("SOLACE_INGEST_MIN_FLUSH_MS", 10_000),
    maxActiveKeys: num("SOLACE_INGEST_MAX_KEYS", 3),
    /** A run with no end and no event for this long shows as "no end event received". */
    staleRunMinutes: 60,
    /** A stale report is rebuilt at most this often per run. */
    rebuildMinSeconds: 60,
  };
}
export type IngestLimits = ReturnType<typeof ingestLimits>;
