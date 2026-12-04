import type { Metadata } from "next";
import { headers } from "next/headers";
import { ExternalLink } from "lucide-react";
import { SharedConversationForm } from "@/components/workspace/forms";
import { Card, WsHeader } from "@/components/workspace/ui";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { sharedImportLimits } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Investigate a shared conversation" };
/** The import action runs on this page: up to ~40 s of reads from OpenHands (see SHARED_LIMITS), within Hobby limits. */
export const maxDuration = 60;

export default async function SharedConversationPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const limits = sharedImportLimits();
  return (
    <>
      <WsHeader
        eyebrow="OpenHands · experimental"
        title="Investigate a shared OpenHands conversation"
        description="Paste a publicly shared OpenHands Cloud conversation link. Solace reads the conversation's recorded events and reconstructs what the agent did: no API key, and nothing for the agent's owner to install."
      />
      {turnstileSiteKey() && <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce={nonce} />}
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <Card>
          <SharedConversationForm turnstileSiteKey={turnstileSiteKey()} />
          <p className="mt-4 text-[13px] text-ink-3">
            The investigation is saved in an anonymous workspace tied to this browser (a cookie). Delete the workspace in Settings when you are done on a shared computer.
          </p>
        </Card>
        <div className="grid content-start gap-6">
          <Card title="What Solace reads">
            <ul className="list-disc space-y-1.5 pl-5 text-[13.5px] text-ink-2" data-testid="shared-disclosure">
              <li>Only conversations their owner has shared publicly in OpenHands Cloud (Public Share). Private conversations and organisation-only shares cannot be read.</li>
              <li>The conversation&apos;s details and its recorded events (tool calls, results, errors and messages), from OpenHands&apos; public sharing API. OpenHands does not publish a shared conversation&apos;s execution status, so the outcome is inferred from the events.</li>
              <li>At most 500 events per conversation. When there are more, or OpenHands is too slow, the report says it is incomplete and how much was read.</li>
              <li>Recognisable secrets (tokens, keys, passwords) are redacted before anything is analysed or stored; redaction is pattern-based and can miss some. Raw events are not stored; inputs and outputs are trimmed to 2,000 characters.</li>
              <li>Every report records the share link and when it was read. The owner can change or stop sharing the conversation afterwards.</li>
              <li>Limits: {limits.perWorkspacePerDay} shared conversations per workspace per day.</li>
            </ul>
            <a href="https://docs.openhands.dev/openhands/usage/agent-canvas/conversations" target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">
              How sharing works in OpenHands <ExternalLink className="size-3" aria-hidden />
            </a>
          </Card>
        </div>
      </div>
    </>
  );
}
