import type { Metadata } from "next";
import Link from "next/link";
import { AgentStatusBadge, Card, Empty, LinkButton, When, WsHeader } from "@/components/workspace/ui";
import { FormNotice } from "@/components/auth/forms";
import { requireUser } from "@/lib/auth/session";
import { agentStats, listAgents } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Agents" };

export default async function AgentsPage({ searchParams }: PageProps<"/app/agents">) {
  const user = await requireUser("/app/agents");
  const sp = await searchParams;
  const [agents, stats] = await Promise.all([listAgents(user.id), agentStats(user.id)]);

  return (
    <>
      <WsHeader title="Agents" description="Agent connections and what Solace has found in their executions." actions={<LinkButton href="/app/connect">Connect agent</LinkButton>} />
      {sp.removed && (
        <div className="mb-4">
          <FormNotice>The connection and its stored API key were removed.</FormNotice>
        </div>
      )}
      <Card>
        {agents.length === 0 ? (
          <Empty title="No agents connected" action={<LinkButton href="/app/connect">Connect agent</LinkButton>}>
            Connect OpenHands Cloud with an API key to start investigating its executions.
          </Empty>
        ) : (
          <div className="-mx-4 -my-4 overflow-x-auto sm:-mx-5">
            <table className="w-full min-w-[760px] text-left text-[14px]" data-testid="agents-table">
              <thead className="border-b border-line text-[12.5px] text-ink-3">
                <tr>
                  <th className="px-5 py-3 font-medium">Agent</th>
                  <th className="px-3 py-3 font-medium">Status</th>
                  <th className="px-3 py-3 font-medium">Last activity</th>
                  <th className="px-3 py-3 text-right font-medium">Executions investigated</th>
                  <th className="px-3 py-3 text-right font-medium">Failed tool calls</th>
                  <th className="px-3 py-3 text-right font-medium">Findings</th>
                  <th className="px-5 py-3 font-medium">History</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {agents.map((a) => {
                  const s = stats.get(a.id);
                  return (
                    <tr key={a.id} className="hover:bg-surface-2">
                      <td className="px-5 py-3">
                        <Link href={`/app/agents/${a.id}`} className="font-medium text-ink hover:text-accent-text">{a.name}</Link>
                        <span className="block text-[12.5px] text-ink-3">OpenHands Cloud{a.account ? ` · ${a.account}` : ""}</span>
                      </td>
                      <td className="px-3 py-3"><AgentStatusBadge status={a.status} /></td>
                      <td className="whitespace-nowrap px-3 py-3 text-ink-2">{a.lastActivityAt ? <When at={a.lastActivityAt} /> : <span className="text-ink-3">Not read yet</span>}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{s?.executions ?? 0}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{s?.failures ?? 0}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{s?.anomalies ?? 0}</td>
                      <td className="px-5 py-3">
                        <Link href={`/app/investigations?agent=${a.id}`} className="text-[13px] font-medium text-accent-text hover:underline">Investigations</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-4 text-[13px] text-ink-3">Counts cover executions you have investigated in Solace, not every execution the agent has run.</p>
    </>
  );
}
