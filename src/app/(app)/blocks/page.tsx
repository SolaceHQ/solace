"use client";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { TimeAgo } from "@/components/ui/data";
import { Button, EmptyState, LoadingBlock, Panel } from "@/components/ui/primitives";
import { hrefBlock, useNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import type { NetworkStatus } from "@/lib/services/network";
import { useRouter } from "next/navigation";
import { LiveStatus } from "@/components/ui/LiveStatus";
import { LIVE_CACHE_MS, LIVE_POLL_MS } from "@/config/polling";

export default function BlocksPage() {
  const network = useNetwork();
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [num, setNum] = useState("");
  const api = useApi<NetworkStatus>(`/api/v1/network?network=${network}`, { pollMs: paused ? undefined : LIVE_POLL_MS.network });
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
              <span className="mb-1 block">
                {paused
                  ? "Paused"
                  : `Checking every ${LIVE_POLL_MS.network / 1000} seconds while this tab is visible; the block list itself is refreshed every ${LIVE_CACHE_MS.recentBlocks / 1000} seconds to stay within the RPC budget.`}
              </span>
              {data && (
                <span className="mb-1 block tabular">
                  Blocks up to #{data.recentBlocksHead.toLocaleString("en-US")}, retrieved <TimeAgo ts={Math.floor(Date.parse(data.recentBlocksFetchedAt) / 1000)} />
                </span>
              )}
              <LiveStatus
                testId="blocks-live-status"
                network={network}
                host={data?.rpcHost}
                fallbackReason={data?.fallbackReason}
                fetchedAt={data?.fetchedAt}
                updatedAt={api.updatedAt}
                refreshing={api.refreshing}
                error={error}
                hasData={!!data}
                pollMs={LIVE_POLL_MS.network}
                paused={paused}
                onRetry={reload}
              />
            </>
          }
        >
          {/* The failure, its reason and the one Retry live in the status line above; this only fills the empty panel. */}
          {error && !data && <EmptyState title="Blocks unavailable">No blocks are shown until recent blocks can be loaded.</EmptyState>}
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
