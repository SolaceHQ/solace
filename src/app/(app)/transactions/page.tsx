"use client";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { BlockTxList } from "@/components/investigation/BlockTxList";
import { Button, ErrorState, LoadingBlock, Panel } from "@/components/ui/primitives";
import { TimeAgo } from "@/components/ui/data";
import { hrefBlock, useNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import type { BlockReport } from "@/lib/services/block";
import { RecentLookups } from "@/components/investigation/RecentLookups";
import { LiveStatus } from "@/components/ui/LiveStatus";

export default function TransactionsPage() {
  const network = useNetwork();
  const [paused, setPaused] = useState(false);
  const api = useApi<BlockReport>(`/api/v1/block/latest?network=${network}`, { pollMs: paused ? undefined : 5000 });
  const { data: b, error, loading, reload } = api;
  return (
    <>
      <PageHeader
        eyebrow="Transactions"
        title="Transactions"
        description="Pick any transaction to reconstruct what happened, step by step. Paste a hash in search to investigate a specific one."
        actions={
          <>
            <Button size="sm" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
              {paused ? "Resume live updates" : "Pause live updates"}
            </Button>
            <Button size="sm" variant="primary" onClick={() => window.dispatchEvent(new Event("solace:focus-search"))}>
              Look up a transaction
            </Button>
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel
          title={b ? <>Latest block <Link className="tabular text-accent-text hover:underline" href={hrefBlock(b.number, network)}>#{b.number.toLocaleString("en-US")}</Link></> : "Latest block"}
          description={
            <>
              {b && (
                <span className="mb-1 block">
                  Produced <TimeAgo ts={b.timestamp} />
                </span>
              )}
              <LiveStatus
                testId="tx-feed-live-status"
                network={network}
                host={b?.source.rpcHost}
                fetchedAt={b?.source.fetchedAt}
                updatedAt={api.updatedAt}
                refreshing={api.refreshing}
                error={error}
                hasData={!!b}
                pollMs={5000}
                paused={paused}
                onRetry={reload}
              />
            </>
          }
        >
          {error && !b && <ErrorState title="Latest block unavailable" message={error.message} code={error.code} onRetry={reload} />}
          {loading && !b && <LoadingBlock rows={8} label="Loading the latest block" />}
          {b && (
            <div className={error ? "opacity-60" : undefined}>
              <BlockTxList block={b} network={network} />
            </div>
          )}
        </Panel>
        <Panel title="Recently investigated">
          <RecentLookups kind="tx" />
        </Panel>
      </div>
    </>
  );
}
