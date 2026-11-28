"use client";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { TimeAgo } from "@/components/ui/data";
import { Button, ErrorState, LoadingBlock, Panel } from "@/components/ui/primitives";
import { hrefBlock, useNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import type { NetworkStatus } from "@/lib/services/network";
import { useRouter } from "next/navigation";
import { LiveStatus } from "@/components/ui/LiveStatus";

export default function BlocksPage() {
  const network = useNetwork();
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [num, setNum] = useState("");
  const api = useApi<NetworkStatus>(`/api/v1/network?network=${network}`, { pollMs: paused ? undefined : 4000 });
  const { data, error, loading, reload } = api;
  return (
    <>
      <PageHeader
        eyebrow="Blocks"
        title="Latest blocks"
        description="Live feed from Robinhood Chain. Blocks are produced roughly every few hundred milliseconds."
        actions={
          <Button size="sm" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
            {paused ? "Resume live updates" : "Pause live updates"}
          </Button>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Panel
          title="Recent blocks"
          description={
            <>
              <span className="mb-1 block">{paused ? "Paused" : "Refreshing every 4 seconds while this tab is visible"}</span>
              <LiveStatus
                testId="blocks-live-status"
                network={network}
                host={data?.rpcHost}
                fetchedAt={data?.fetchedAt}
                updatedAt={api.updatedAt}
                refreshing={api.refreshing}
                error={error}
                hasData={!!data}
                pollMs={4000}
                paused={paused}
                onRetry={reload}
              />
            </>
          }
        >
          {error && !data && <ErrorState title="Blocks unavailable" message={error.message} code={error.code} onRetry={reload} />}
          {loading && !data && <LoadingBlock rows={10} label="Loading recent blocks" />}
          {data && (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {data.recentBlocks.map((b) => (
                <li key={b.number}>
                  <Link href={hrefBlock(b.number, network)} className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-surface-2">
                    <span className="tabular font-medium text-accent-text">#{b.number.toLocaleString("en-US")}</span>
                    <span className="tabular text-ink-2">{b.txCount} txs</span>
                    <span className="hidden tabular text-ink-3 sm:inline">{Number(b.gasUsed).toLocaleString("en-US")} gas</span>
                    <TimeAgo ts={b.timestamp} className="ml-auto text-[12px] text-ink-3" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Go to block">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const v = num.replace(/[,_\s#]/g, "");
              if (/^\d{1,12}$/.test(v)) router.push(hrefBlock(v, network));
            }}
            className="flex gap-2"
          >
            <label className="sr-only" htmlFor="blocknum">
              Block number
            </label>
            <input
              id="blocknum"
              inputMode="numeric"
              value={num}
              onChange={(e) => setNum(e.target.value)}
              placeholder="e.g. 124900000"
              className="h-10 min-w-0 flex-1 rounded-lg border border-line-strong px-3 text-sm focus:border-accent focus:outline-none"
            />
            <Button variant="primary" type="submit" disabled={!/^\d{1,12}$/.test(num.replace(/[,_\s#]/g, ""))}>
              Open
            </Button>
          </form>
        </Panel>
      </div>
    </>
  );
}
