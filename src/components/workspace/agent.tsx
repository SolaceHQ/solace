import { OpenHandsError } from "@/lib/agents/openhands";
import { investigateAction } from "@/lib/workspace/actions";
import { agentConversations, type Agent } from "@/lib/workspace/service";
import { PendingButton, TroubleshootingBox, VerifiedBox } from "./forms";
import { Empty, When } from "./ui";

/** The stored outcome of the last verification. Never claims a connection that was not verified. */
export function ConnectionOutcome({ agent }: { agent: Agent }) {
  if (agent.status === "connected") return <VerifiedBox account={agent.account} />;
  if (agent.status === "failed")
    return <TroubleshootingBox problem={agent.problem ?? { kind: "unexpected", detail: agent.statusDetail ?? "The last verification failed.", steps: ["Verify again, or remove this connection and add it with a new key."] }} />;
  return (
    <div role="status" className="rounded-lg border border-line-strong bg-surface-2 p-4 text-[14px] text-ink-2" data-testid="verify-pending">
      <b className="text-ink">Not verified yet.</b> Solace has stored this connection but has not confirmed that OpenHands accepts the key. Run verification to check it.
    </div>
  );
}

/**
 * Recent conversations from the agent's OpenHands account, each with an "Investigate" action.
 * Read live on every view; failures to read are shown, never replaced by an empty list.
 */
export async function ConversationPicker({ agent, userId, onboarding }: { agent: Agent; userId: string; onboarding?: boolean }) {
  if (agent.status !== "connected") return <Empty title="Verify the connection first">Conversations can be read once OpenHands has accepted the key.</Empty>;
  let list;
  try {
    list = await agentConversations(userId, agent.id, 20);
  } catch (e) {
    const detail = e instanceof OpenHandsError ? e.info.detail : "The conversations could not be read.";
    return (
      <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-4 text-[14px] text-danger" data-testid="conversations-error">
        Could not read conversations from OpenHands: {detail} Reload the page to try again.
      </div>
    );
  }
  if (list.length === 0)
    return (
      <Empty title="No conversations in this OpenHands account yet">
        Run a task in OpenHands Cloud, then reload this page. Each conversation is one execution Solace can reconstruct.
      </Empty>
    );
  return (
    <ul className="-my-2 divide-y divide-line" data-testid="conversations">
      {list.map((c) => (
        <li key={c.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="truncate text-[14.5px] font-medium text-ink">{c.title?.trim() || `Conversation ${c.id.slice(0, 8)}`}</p>
            <p className="text-[12.5px] text-ink-3">
              <span className="font-mono">{c.id}</span>
              {c.execution_status && <> · {c.execution_status}</>}
              {c.updated_at && <> · updated <When at={c.updated_at} /></>}
            </p>
          </div>
          <form action={investigateAction}>
            <input type="hidden" name="agentId" value={agent.id} />
            <input type="hidden" name="conversationId" value={c.id} />
            {onboarding && <input type="hidden" name="onboarding" value="1" />}
            <PendingButton variant="secondary" pendingLabel="Reconstructing…">Investigate</PendingButton>
          </form>
        </li>
      ))}
    </ul>
  );
}
