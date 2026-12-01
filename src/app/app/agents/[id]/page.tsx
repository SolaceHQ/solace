import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ConnectionOutcome, ConversationPicker } from "@/components/workspace/agent";
import { VerifyForm } from "@/components/workspace/forms";
import { AgentStatusBadge, buttonClass, Card, FormError, When } from "@/components/workspace/ui";
import { currentWorkspace } from "@/lib/workspace/identity";
import { removeAgentAction } from "@/lib/workspace/actions";
import { getAgent } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Agent" };

export default async function AgentPage({ params, searchParams }: PageProps<"/app/agents/[id]">) {
  const { id } = await params;
  const ws = await currentWorkspace();
  const agent = ws ? await getAgent(ws.id, id) : null;
  if (!ws || !agent) notFound();
  const sp = await searchParams;

  return (
    <>
      <Link href="/app/agents" className="text-[13px] font-medium text-accent-text hover:underline">← Agents</Link>
      <div className="mb-6 mt-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink wrap-anywhere sm:text-[32px]">{agent.name}</h1>
          <p className="mt-1 text-[13.5px] text-ink-2">
            OpenHands Cloud · <span className="font-mono">{agent.baseUrl}</span>
            {agent.lastVerifiedAt && <> · verified <When at={agent.lastVerifiedAt} /></>}
          </p>
        </div>
        <div className="shrink-0">
          <AgentStatusBadge status={agent.status} />
        </div>
      </div>
      {sp.error === "rate-limited" && (
        <div className="mb-4">
          <FormError>Too many investigations in a short time. Wait a few minutes and try again.</FormError>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <Card title="Executions">
          <p className="mb-4 text-[13.5px] text-ink-3">Recent conversations from this OpenHands account. Investigating one reads its events and reconstructs it.</p>
          <ConversationPicker agent={agent} workspaceId={ws.id} />
        </Card>
        <div className="grid min-w-0 content-start gap-6">
          <Card title="Connection">
            <div className="space-y-4">
              <ConnectionOutcome agent={agent} />
              <VerifyForm agentId={agent.id} label={agent.status === "pending" ? "Verify connection" : "Verify again"} />
            </div>
          </Card>
          <Card title="Remove connection">
            <p className="text-[13.5px] text-ink-2">Deletes the stored API key. Investigations already made are kept. To fully revoke access, also delete the key in OpenHands Cloud.</p>
            <form action={removeAgentAction} className="mt-3">
              <input type="hidden" name="agentId" value={agent.id} />
              <button type="submit" className={buttonClass.danger}>Remove connection</button>
            </form>
          </Card>
        </div>
      </div>
    </>
  );
}
