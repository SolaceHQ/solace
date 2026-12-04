import "server-only";
import { redact } from "@/lib/ingest/redact";
import { normalizeOpenHands, OPENHANDS_PROFILE } from "./adapters/openhands";
import { buildReport } from "./normalized";
import type { AgentReport } from "./types";
import { countSharedEvents, fetchSharedConversation, fetchSharedEvents, SHARED_LIMITS, type SharedLink } from "./openhandsShared";

/**
 * Turn a publicly shared OpenHands conversation into an investigation report with the existing
 * pipeline: the OpenHands adapter, then the source-independent analysis (as reconstructConversation),
 * with one difference. OpenHands does not publish a shared conversation's execution status, and the
 * conversation may still be running or only partly read, so the run is never assumed to have ended:
 * without a recorded error the outcome is "unknown" rather than "completed".
 *
 * Everything read from OpenHands is redacted (recognisable secrets) before it reaches the pipeline, so
 * nothing unredacted is analysed, stored or displayed. Raw events are never stored: only the report,
 * whose inputs and outputs are already shortened by the pipeline. The owner's user id and sandbox id,
 * which the shared metadata includes, are not kept.
 */

const MAX_DEPTH = 40;

/** OpenHands conventions, except that an unrecorded status never counts as ended. */
export const SHARED_PROFILE = { ...OPENHANDS_PROFILE, hasEnded: () => false };

/** Redact every string inside a JSON value. Returns the copy and how many strings changed. */
export function redactDeep(value: unknown): { value: unknown; changed: number } {
  let changed = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      const r = redact(v);
      if (r !== v) changed++;
      return r;
    }
    if (depth > MAX_DEPTH || v === null || typeof v !== "object") return depth > MAX_DEPTH ? null : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, depth + 1);
    return out;
  };
  const out = walk(value, 0);
  return { value: out, changed };
}

/** Limitations specific to this source, shown after the adapter's own. */
function sharedLimitations(s: { retrievedAt: string; eventsRead: number; eventsTotal: number | null; stoppedEarly: boolean; truncated: boolean; redactedValues: number }): string[] {
  const out = [
    `Source: a publicly shared OpenHands Cloud conversation, read on ${s.retrievedAt} from OpenHands' public sharing endpoints, without the owner's API key. Its owner can change or stop sharing it; this report reflects it at retrieval time.`,
    "OpenHands does not publish the execution status of shared conversations, so the outcome is inferred from the recorded events alone.",
    `Recognisable secrets (tokens, keys, passwords, credentials in URLs) were redacted before analysis and storage${s.redactedValues ? ` (${s.redactedValues} text value${s.redactedValues === 1 ? "" : "s"} changed)` : ""}. Redaction is pattern-based and can miss some.`,
  ];
  if (s.truncated) {
    const of = s.eventsTotal !== null && s.eventsTotal > s.eventsRead ? ` of ${s.eventsTotal.toLocaleString("en-US")}` : "";
    out.push(
      s.stoppedEarly
        ? `Incomplete: OpenHands was too slow to return every event, so only the first ${s.eventsRead.toLocaleString("en-US")}${of} events were read.`
        : `Incomplete: Solace reads at most ${SHARED_LIMITS.maxEvents.toLocaleString("en-US")} events per shared conversation; ${s.eventsRead.toLocaleString("en-US")}${of} were read and later activity is not included.`,
    );
  }
  return out;
}

export interface SharedReport {
  report: AgentReport;
  name: string;
}

/** Retrieve a shared conversation and build its report. Throws SharedConversationError on failure. */
export async function buildSharedReport(link: SharedLink, now = () => new Date()): Promise<SharedReport> {
  const deadline = Date.now() + SHARED_LIMITS.deadlineMs;
  const conv = await fetchSharedConversation(link, deadline);
  const { events, truncated, stoppedEarly } = await fetchSharedEvents(link, deadline);
  const eventsTotal = truncated ? await countSharedEvents(link, deadline) : events.length;
  const retrievedAt = now().toISOString();

  const red = redactDeep(events);
  const title = conv.title ? redact(conv.title) : null;
  const run = normalizeOpenHands(
    {
      id: link.conversationId,
      title,
      executionStatus: null, // not published for shared conversations
      model: conv.llm_model ?? null,
      repository: conv.selected_repository ?? null,
      createdAt: conv.created_at ?? null,
      updatedAt: conv.updated_at ?? null,
    },
    red.value as unknown[],
    { truncated, fetchedAt: retrievedAt },
  );
  const report = buildReport({ ...run, profile: SHARED_PROFILE });
  const redactedValues = red.changed + (title !== (conv.title ?? null) ? 1 : 0);
  report.limitations.push(...sharedLimitations({ retrievedAt, eventsRead: events.length, eventsTotal, stoppedEarly, truncated, redactedValues }));
  report.source = { kind: "openhands-shared", url: link.url, retrievedAt, eventsRead: events.length, eventsTotal, incomplete: truncated, redactedValues };
  const name = title?.trim() || `Shared conversation ${link.conversationId.slice(0, 8)}`;
  return { report, name: name.slice(0, 200) };
}
