import type { Metadata } from "next";
import Link from "next/link";
import { Card, Empty, When, WsHeader } from "@/components/workspace/ui";
import { cx } from "@/components/ui/cx";
import { currentWorkspace } from "@/lib/workspace/identity";
import { listActivity, type ActivityKind } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Activity" };

const TONE: Record<ActivityKind, string> = {
  "agent-connected": "bg-info",
  "agent-verified": "bg-accent-text",
  "agent-failed": "bg-danger",
  "agent-removed": "bg-ink-3",
  "investigation-created": "bg-accent-text",
  "investigation-failed": "bg-danger",
  "ingest-key-created": "bg-info",
  "ingest-key-revoked": "bg-ink-3",
  "ingest-admitted": "bg-accent-text",
  "case-created": "bg-accent-text",
  "browser-attached": "bg-warn",
  "browser-revoked": "bg-ink-3",
  "transfer-created": "bg-info",
};

export default async function ActivityPage() {
  const ws = await currentWorkspace();
  const items = ws ? await listActivity(ws.id, 200) : [];
  return (
    <>
      <WsHeader title="Activity" description="Everything that happened in your workspace, newest first." />
      <Card>
        {items.length === 0 ? (
          <Empty title="No activity yet" />
        ) : (
          <ol className="-my-1 divide-y divide-line" data-testid="activity">
            {items.map((a) => {
              const href = a.investigationId ? `/app/investigations/${a.investigationId}` : a.agentId && a.kind !== "agent-removed" ? `/app/agents/${a.agentId}` : null;
              return (
                <li key={a.id} className="flex gap-3 py-3">
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", TONE[a.kind])} aria-hidden />
                  <div className="min-w-0 flex-1">
                    {/* One line per entry; the tooltip has the full text and, for a shortened name, the full connection name. */}
                    <p title={a.agentName && a.agentName.length > 40 ? `${a.summary}\nConnection: ${a.agentName}` : a.summary} className="truncate text-[14px] text-ink">{href ? <Link href={href} className="hover:text-accent-text hover:underline">{a.summary}</Link> : a.summary}</p>
                    <p className="text-[12.5px] text-ink-3"><When at={a.at} /></p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </>
  );
}
