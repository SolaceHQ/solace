/** The schema as deployed to production at commit 381a8c9 (before SDK ingestion and browser sessions), for migration tests. Do not edit. */
export const SCHEMA_381A8C9: string[] = [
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
];
