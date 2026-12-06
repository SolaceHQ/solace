"use server";
import { redirect } from "next/navigation";
import { DatabaseNotConfigured } from "@/lib/db";
import { throttle } from "@/lib/security/throttle";
import { runWithBudget } from "@/lib/server/requestContext";
import { clientKey, ensureWorkspace, currentWorkspace, WorkspaceLimit } from "@/lib/workspace/identity";
import { logActivity } from "@/lib/workspace/service";
import { ImportError, IMPORT_MAX_BYTES } from "@/lib/agents/importFile";
import { identify } from "./identify";
import { defaultDeps, investigateFile, investigateIdentifier } from "./investigate";
import { CaseStorageFull, CaseTooLarge, saveCase, WorkspaceCasesFull, workspaceRuns } from "./cases";

/**
 * Start an investigation from an identifier or an uploaded execution record. Each runs in the
 * visitor's own anonymous workspace (created on first use), is throttled per client, and reads
 * public sources with a bounded number of upstream calls and a deadline.
 */
export interface InvestigateState {
  error?: string;
  value?: string;
}

const WINDOW = 15 * 60_000;
/** Investigations per client per 15 minutes (public chain reads are shared and rate limited). */
const PER_CLIENT = 10;
/** Upstream calls one identifier investigation may make, and its deadline. */
const CASE_MAX_UPSTREAM_CALLS = 900;
const CASE_DEADLINE_MS = 50_000;

async function limited(): Promise<string | null> {
  const key = await clientKey();
  const r = throttle(`investigate:${key}`, key === "shared" ? PER_CLIENT * 10 : PER_CLIENT, WINDOW);
  return r.ok ? null : `Too many investigations from this network. Try again in ${Math.ceil(r.retryAfterSeconds / 60)} minutes.`;
}

/** Save a completed investigation; `completedAt` is when it completed (the start of its retention). */
async function store(c: Parameters<typeof saveCase>[1], what: string, completedAt: Date): Promise<string> {
  const ws = await ensureWorkspace();
  const { id } = await saveCase(ws.id, c, completedAt);
  await logActivity(ws.id, "case-created", `Investigated ${what}: ${c.summary}`.slice(0, 500), { caseId: id });
  return id;
}

function failure(e: unknown): string | null {
  if (e instanceof DatabaseNotConfigured) return "Workspaces are not available on this deployment yet: no database is configured.";
  if (e instanceof WorkspaceLimit) return "Too many new workspaces from this network. Try again later.";
  if (e instanceof CaseTooLarge || e instanceof CaseStorageFull || e instanceof WorkspaceCasesFull || e instanceof ImportError) return e.message;
  return null;
}

export async function investigateIdentifierAction(_: InvestigateState, form: FormData): Promise<InvestigateState> {
  const value = String(form.get("q") ?? "").slice(0, 300);
  const id = identify(value);
  if (id.kind === "unrecognised" || id.kind === "unsupported") return { error: id.reason, value };
  const blocked = await limited();
  if (blocked) return { error: blocked, value };
  let caseId: string;
  try {
    const ws = await currentWorkspace();
    const deps = defaultDeps(workspaceRuns);
    const { result, expired, clear } = runWithBudget(CASE_MAX_UPSTREAM_CALLS, () => investigateIdentifier(value, { workspaceId: ws?.id ?? null, deps }), CASE_DEADLINE_MS);
    result.catch(() => {});
    let c;
    try {
      c = await Promise.race([result, expired]);
    } finally {
      clear();
    }
    caseId = await store(c, c.subject.label, new Date());
  } catch (e) {
    const msg = failure(e);
    if (msg) return { error: msg, value };
    console.error("[investigate] failed", e instanceof Error ? e.name : "unknown");
    return { error: "The investigation could not be completed. Try again in a moment.", value };
  }
  redirect(`/app/cases/${caseId}`);
}

export async function importExecutionAction(_: InvestigateState, form: FormData): Promise<InvestigateState> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file to upload." };
  if (file.size > IMPORT_MAX_BYTES) return { error: `The file is larger than ${IMPORT_MAX_BYTES / 1_000_000} MB.` };
  const blocked = await limited();
  if (blocked) return { error: blocked };
  let caseId: string;
  try {
    const c = investigateFile(file.name || "uploaded file", await file.text());
    caseId = await store(c, c.subject.label, new Date());
  } catch (e) {
    const msg = failure(e);
    if (msg) return { error: msg };
    console.error("[import] failed", e instanceof Error ? e.name : "unknown");
    return { error: "The file could not be investigated." };
  }
  redirect(`/app/cases/${caseId}`);
}
