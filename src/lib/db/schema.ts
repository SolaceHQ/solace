/**
 * Schema, applied idempotently on first use. Ids are random text (no sequential ids in URLs).
 * There are no user accounts: each visitor's browser holds one anonymous workspace, identified by a
 * random token in an HttpOnly cookie. Only the token's SHA-256 is stored. Agent API keys are
 * encrypted (AES-256-GCM) with SOLACE_SECRET_KEY. Deleting a workspace deletes everything in it.
 */
export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS workspaces_expiry ON workspaces(expires_at)`,
  `CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    framework TEXT NOT NULL,
    base_url TEXT NOT NULL,
    secret_enc TEXT NOT NULL,
    auth_header TEXT,
    status TEXT NOT NULL,
    status_detail TEXT,
    status_kind TEXT,
    account_label TEXT,
    last_verified_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS agents_workspace ON agents(workspace_id)`,
  `CREATE TABLE IF NOT EXISTS investigations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    source_ref TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    execution_status TEXT,
    report JSONB,
    error TEXT,
    events_count INTEGER NOT NULL DEFAULT 0,
    findings_count INTEGER NOT NULL DEFAULT 0,
    max_severity TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS investigations_workspace ON investigations(workspace_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS activity (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id TEXT,
    investigation_id TEXT,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS activity_workspace ON activity(workspace_id, at DESC)`,

  // ---- SDK ingestion (solace.ingest.v1, see docs/ingestion.md). Additive only: existing tables keep
  // their columns and data; `investigations.source` is NULL for OpenHands investigations.
  `ALTER TABLE investigations ADD COLUMN IF NOT EXISTS source TEXT`,
  // Write-only ingestion keys: only the SHA-256 of the 256-bit token is stored; `prefix` is the first
  // characters, shown so a key can be recognised. A key can only add events to its own workspace.
  `CREATE TABLE IF NOT EXISTS ingest_keys (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    accepted_events BIGINT NOT NULL DEFAULT 0,
    duplicate_events BIGINT NOT NULL DEFAULT 0,
    rejected_events BIGINT NOT NULL DEFAULT 0,
    last_rejection TEXT,
    last_delivery JSONB
  )`,
  `CREATE INDEX IF NOT EXISTS ingest_keys_workspace ON ingest_keys(workspace_id)`,
  // One row per SDK run. The first run.end wins (end_event_id is set once); events_version counts
  // accepted batches and built_version records the version the stored report was built from.
  `CREATE TABLE IF NOT EXISTS ingest_runs (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    key_id TEXT,
    name TEXT,
    agent TEXT,
    model TEXT,
    tags JSONB,
    sdk TEXT,
    capture JSONB,
    start_event_id TEXT,
    end_event_id TEXT,
    end_status TEXT,
    end_error JSONB,
    end_dropped INTEGER,
    ended_at TIMESTAMPTZ,
    end_received_at TIMESTAMPTZ,
    conflicting_ends INTEGER NOT NULL DEFAULT 0,
    late_events INTEGER NOT NULL DEFAULT 0,
    events_count INTEGER NOT NULL DEFAULT 0,
    bytes BIGINT NOT NULL DEFAULT 0,
    max_seq INTEGER,
    first_event_at TIMESTAMPTZ,
    last_event_at TIMESTAMPTZ,
    last_received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    events_version INTEGER NOT NULL DEFAULT 0,
    built_version INTEGER NOT NULL DEFAULT 0,
    built_at TIMESTAMPTZ,
    investigation_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, run_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ingest_runs_recent ON ingest_runs(workspace_id, last_received_at DESC)`,
  // Raw events, idempotent on (workspace_id, event_id). payload_hash detects a reused id with different content.
  `CREATE TABLE IF NOT EXISTS ingest_events (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts TIMESTAMPTZ NOT NULL,
    type TEXT NOT NULL,
    payload JSONB NOT NULL,
    payload_hash TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    late BOOLEAN NOT NULL DEFAULT false,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ingest_events_run ON ingest_events(workspace_id, run_id, seq)`,
  `CREATE INDEX IF NOT EXISTS ingest_events_received ON ingest_events(received_at)`,
  // Quota counters (durable, unlike the in-memory throttle). The global row survives workspace deletion.
  `CREATE TABLE IF NOT EXISTS ingest_usage (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    events_accepted INTEGER NOT NULL DEFAULT 0,
    events_rejected INTEGER NOT NULL DEFAULT 0,
    bytes BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace_id, day)
  )`,
  `CREATE TABLE IF NOT EXISTS ingest_global_usage (
    month TEXT PRIMARY KEY,
    requests BIGINT NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS investigations_sdk_age ON investigations(created_at) WHERE source = 'sdk'`,

  // ---- Browsers attached to a workspace (recovery and transfer, lib/workspace/sessions.ts). Additive:
  // `workspaces.token_hash` stays and keeps naming the workspace's first browser, so existing cookies
  // keep working, and a rollback to code without sessions still recognises that browser.
  `CREATE TABLE IF NOT EXISTS workspace_sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    via TEXT NOT NULL,
    label TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS workspace_sessions_workspace ON workspace_sessions(workspace_id)`,
  // Backfill: every existing workspace's browser becomes its first session, with the same token hash.
  // Idempotent (deterministic id), so it is safe on every start and for workspaces created by older code.
  `INSERT INTO workspace_sessions (id, workspace_id, token_hash, via, created_at, last_seen_at)
     SELECT 'wss_' || w.id, w.id, w.token_hash, 'original', w.created_at, w.last_seen_at FROM workspaces w
      WHERE NOT EXISTS (SELECT 1 FROM workspace_sessions s WHERE s.workspace_id = w.id)
     ON CONFLICT DO NOTHING`,
  // Single-use transfer links (15 minutes) and opt-in recovery codes. Only SHA-256 hashes are stored.
  `CREATE TABLE IF NOT EXISTS workspace_transfers (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ,
    used_at TIMESTAMPTZ,
    used_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS workspace_transfers_workspace ON workspace_transfers(workspace_id, kind)`,

  // ---- Self-serve SDK admission (lib/ingest/admission.ts). Additive: older code ignores these tables.
  // An admission is deleted with its workspace; the daily counter survives deletion.
  `CREATE TABLE IF NOT EXISTS ingest_admissions (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    via TEXT NOT NULL,
    terms_version TEXT,
    admitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS ingest_admission_usage (
    day DATE PRIMARY KEY,
    admissions INTEGER NOT NULL DEFAULT 0
  )`,
  // ---- Agent investigations from an identifier or an uploaded execution record (lib/discovery).
  // Only the built case is stored, never the uploaded file. Deleted with the workspace.
  `CREATE TABLE IF NOT EXISTS agent_cases (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    report JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Stored size of the case's JSON in bytes, counted against the storage limits (lib/discovery/cases).
  `ALTER TABLE agent_cases ADD COLUMN IF NOT EXISTS bytes INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS agent_cases_workspace ON agent_cases(workspace_id, created_at DESC)`,
  // Retention (lib/discovery/caseRetention.ts): the tier that applied, when the investigation completed,
  // and when the case is deleted (completed_at + the tier's hours). Cases saved before these columns
  // existed were inserted when their investigation completed, so created_at is their completion time
  // and they get the free tier's 48 hours from it: one that completed more than 48 hours ago is expired
  // (unreachable) as soon as this runs. The backfills touch only rows still missing values, so they are
  // no-ops once done; then the columns become NOT NULL and the window is bounded by a constraint, so no
  // case can have a missing or unlimited expiry (at most 168 hours, MAX_CASE_RETENTION_HOURS).
  `ALTER TABLE agent_cases ADD COLUMN IF NOT EXISTS retention TEXT`,
  `ALTER TABLE agent_cases ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`,
  `ALTER TABLE agent_cases ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,
  `UPDATE agent_cases SET completed_at = created_at WHERE completed_at IS NULL`,
  `UPDATE agent_cases SET retention = 'free', expires_at = completed_at + interval '48 hours' WHERE retention IS NULL OR expires_at IS NULL`,
  `ALTER TABLE agent_cases ALTER COLUMN retention SET NOT NULL`,
  `ALTER TABLE agent_cases ALTER COLUMN completed_at SET NOT NULL`,
  `ALTER TABLE agent_cases ALTER COLUMN expires_at SET NOT NULL`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_cases_retention_bounded') THEN
       ALTER TABLE agent_cases ADD CONSTRAINT agent_cases_retention_bounded
         CHECK (expires_at > completed_at AND expires_at <= completed_at + interval '168 hours');
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS agent_cases_expiry ON agent_cases(expires_at)`,
  // The activity entry recording a case is deleted with the case (it names what was investigated).
  `ALTER TABLE activity ADD COLUMN IF NOT EXISTS case_id TEXT REFERENCES agent_cases(id) ON DELETE CASCADE`,
];
