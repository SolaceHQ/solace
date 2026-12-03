/**
 * Reconstruct an OpenHands conversation into an investigation: the OpenHands adapter followed by the
 * source-independent report builder (see normalized.ts). Pure and deterministic.
 *
 * Kept as the entry point for the OpenHands integration (workspace service, example page, tests); its
 * output is pinned byte for byte by src/lib/agents/__golden__.
 */
import type { AgentReport } from "./types";
import { normalizeOpenHands } from "./adapters/openhands";
import { buildReport } from "./normalized";

export function reconstructConversation(conv: AgentReport["conversation"], rawEvents: unknown[], opts: { truncated: boolean; fetchedAt: string }): AgentReport {
  return buildReport(normalizeOpenHands(conv, rawEvents, opts));
}
