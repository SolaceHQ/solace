"use client";
import Link from "next/link";
import { Activity, Blocks, Fuel, Gauge, Plus, ShieldCheck } from "lucide-react";
import { NETWORKS } from "@/config/chains";
import { LIVE_POLL_MS } from "@/config/polling";
import { PageHeader } from "@/components/layout/PageHeader";
import { ProvenanceBadge, TimeAgo } from "@/components/ui/data";
import { Button, EmptyState, LoadingBlock, Panel, Skeleton, cx } from "@/components/ui/primitives";
import { LiveStatus } from "@/components/ui/LiveStatus";
import { BlockTxList } from "@/components/investigation/BlockTxList";
import { RecentLookups } from "@/components/investigation/RecentLookups";
import { hrefBlock, hrefTx, useNetwork, withNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import { useHistory, useInvestigations } from "@/lib/client/storage";
import { formatAmount } from "@/lib/format/units";
import type { NetworkStatus } from "@/lib/services/network";
import type { BlockReport } from "@/lib/services/block";

/** Real mainnet transactions recorded during development, each exercising a different reconstruction path. */
const EXAMPLES = [
  { hash: "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158", label: "Contract-executed route across V4 and V3 pools" },
  { hash: "0x6780a6f519cba9f789b3d444c6feeb0780bfdd9edc1a44a2eddf3b7b783a3266", label: "Two-hop V3 swap" },
  { hash: "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69", label: "Native ETH swap through a V4 pool" },
  { hash: "0xbf41ed0ff12ecb9e5dca882f337cf1e113ba7e6ebf72bdc72a8fab712f278b48", label: "Unlimited token approval" },
  { hash: "0xa16124792920099279642787582e4a182f866bfef7e5c8b6b1890249e33346cc", label: "Reverted transaction" },
];

function Stat({
  icon: Icon,
  label,
  children,
  sub,
  loading,
  unavailable,
  stale,
}: {
  icon: typeof Activity;
  label: string;
  children: React.ReactNode;
  sub?: React.ReactNode;
  loading?: boolean;
  /** No value could be loaded: say so instead of showing a blank or a perpetual skeleton. */
  unavailable?: boolean;
  /** Value is from an earlier successful refresh and is not current. */
  stale?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface p-4" data-stale={stale || undefined}>
      <div className="flex items-center gap-2 text-[13px] text-ink-2">
        <Icon className="size-4 text-ink-3" strokeWidth={1.75} aria-hidden />
        {label}
        {stale && <span className="ml-auto rounded bg-warn-soft px-1.5 text-[11px] font-medium text-warn">Stale</span>}
      </div>
      <div className={cx("mt-2 text-[22px] font-semibold tracking-[-0.02em] text-ink tabular", stale && "text-ink-3")}>
        {loading ? <Skeleton className="h-7 w-24" /> : unavailable ? <span className="text-[16px] font-medium text-ink-3">Unavailable</span> : children}
      </div>
      {sub && <div className="mt-1 min-w-0 text-[12px] text-ink-3">{sub}</div>}
    </div>
  );
}

function BlockChart({ status }: { status: NetworkStatus }) {
  const network = useNetwork();
  const blocks = [...status.recentBlocks].reverse();
  const max = Math.max(1, ...blocks.map((b) => b.txCount));
  return (
    <div>
      <div className="flex h-40 items-end gap-[3px] sm:gap-1" role="img" aria-label={`Transactions per block for the last ${blocks.length} blocks, max ${max}`}>
        {blocks.map((b) => (
          <Link
            key={b.number}
            href={hrefBlock(b.number, network)}
            className="group relative flex h-full flex-1 items-end"
            title={`Block ${b.number.toLocaleString("en-US")}: ${b.txCount} transactions`}
          >
            <span className="w-full rounded-t-[3px] bg-accent-ring/70 transition-colors group-hover:bg-accent" style={{ height: `${Math.max(4, (b.txCount / max) * 100)}%` }} />
          </Link>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-ink-3 tabular">
        <span>#{blocks[0]?.number.toLocaleString("en-US")}</span>
        <span>max {max} txs per block</span>
        <span>#{blocks[blocks.length - 1]?.number.toLocaleString("en-US")}</span>
      </div>
    </div>
  );
}

export default function OverviewPage() {
  const network = useNetwork();
  const n = NETWORKS[network];
  const net = useApi<NetworkStatus>(`/api/v1/network?network=${network}`, { pollMs: LIVE_POLL_MS.network });
  const { data: s, error, loading, reload } = net;
  const lb = useApi<BlockReport>(`/api/v1/block/latest?network=${network}`, { pollMs: LIVE_POLL_MS.latestBlock });
  const latest = lb.data;
  // One failure (typically a rate limit) hitting both live requests is reported once, by the page status,
  // whose Retry then reloads both. Different failures keep their own message and Retry.
  const sameFailure = !!error && !!lb.error && error.code === lb.error.code && error.message === lb.error.message;
  const retryLive = () => {
    reload();
    if (sameFailure) lb.reload();
  };
  const stale = !!s && !!error;
  const none = !s && !loading;
  const investigations = useInvestigations();
  const history = useHistory();

  return (
    <>
      <PageHeader
        eyebrow="On-chain tools"
        title="Execution reconstruction for Robinhood Chain"
        description="Turn raw transactions and logs into explainable timelines, asset flows and entity relationships. Every conclusion is tied to on-chain evidence."
        actions={
          <Button variant="primary" onClick={() => window.dispatchEvent(new Event("solace:focus-search"))} className="md:inline-flex">
            <Plus className="size-4" strokeWidth={2} /> New investigation
          </Button>
        }
      />

      <div className="mb-3">
        <LiveStatus
          testId="network-live-status"
          network={network}
          host={s?.rpcHost}
          fallbackReason={s?.fallbackReason}
          fetchedAt={s?.fetchedAt}
          updatedAt={net.updatedAt}
          refreshing={net.refreshing}
          error={error}
          hasData={!!s}
          pollMs={LIVE_POLL_MS.network}
          onRetry={retryLive}
        />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat icon={Blocks} label="Latest block" loading={loading && !s} unavailable={none} stale={stale} sub={s && <>Produced <TimeAgo ts={s.headTimestamp} /></>}>
          {s?.head.toLocaleString("en-US")}
        </Stat>
        <Stat icon={Gauge} label="Avg. block time" loading={loading && !s} unavailable={none} stale={stale} sub={s && `Derived over last ${s.sampleSpan.toLocaleString("en-US")} blocks`}>
          {s?.avgBlockTimeMs !== null && s?.avgBlockTimeMs !== undefined ? `${s.avgBlockTimeMs} ms` : "n/a"}
        </Stat>
        <Stat icon={Fuel} label="Gas price" loading={loading && !s} unavailable={none} stale={stale} sub="eth_gasPrice at retrieval">
          {s?.gasPriceWei ? `${formatAmount(s.gasPriceWei, 9, 4)} gwei` : "n/a"}
        </Stat>
        <Stat
          icon={ShieldCheck}
          label="Chain verification"
          loading={loading && !s}
          unavailable={none}
          stale={stale}
          sub={s && <span className="block truncate" title={s.rpcHost}>{s.rpcHost} · {s.rpcLatencyMs} ms</span>}
        >
          <span className={cx("text-[18px]", s?.chainIdVerified ? "text-accent-text" : "text-danger")}>
            {s ? (s.chainIdVerified ? `ID ${s.reportedChainId} verified` : `Mismatch (${s.reportedChainId})`) : null}
          </span>
        </Stat>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          <Panel
            title="Network activity"
            description={
              s ? (
                <>
                  Transactions per block, last {s.recentBlocks.length} blocks up to #{s.recentBlocksHead.toLocaleString("en-US")} on {n.name}, retrieved{" "}
                  <TimeAgo ts={Math.floor(Date.parse(s.recentBlocksFetchedAt) / 1000)} />. Refreshed less often than the head to stay within the RPC budget.
                </>
              ) : (
                `Transactions per block for recent blocks on ${n.name}.`
              )
            }
            actions={<ProvenanceBadge value={s && !stale ? "verified" : "unavailable"} />}
          >
            {s ? (
              <div className={cx(stale && "opacity-60")}>
                <BlockChart status={s} />
              </div>
            ) : none ? (
              <EmptyState title="Network activity unavailable">Block data could not be loaded. Use Retry above; nothing is shown in its place.</EmptyState>
            ) : (
              <Skeleton className="h-40 w-full" />
            )}
          </Panel>

          <Panel
            title="Latest transactions"
            description={
              <>
                {latest && (
                  <span className="mb-1 block">
                    Block <Link href={hrefBlock(latest.number, network)} className="tabular text-accent-text hover:underline">#{latest.number.toLocaleString("en-US")}</Link>, produced <TimeAgo ts={latest.timestamp} />
                  </span>
                )}
                <LiveStatus
                  testId="latest-live-status"
                  network={network}
                  host={latest?.source.rpcHost}
                  fallbackReason={latest?.source.fallbackReason}
                  fetchedAt={latest?.source.fetchedAt}
                  updatedAt={lb.updatedAt}
                  refreshing={lb.refreshing}
                  error={lb.error}
                  hasData={!!latest}
                  pollMs={LIVE_POLL_MS.latestBlock}
                  onRetry={lb.reload}
                  errorShownAbove={sameFailure}
                />
              </>
            }
            actions={
              <Link href={withNetwork("/chain/transactions", network)} className="text-[13px] font-medium text-accent-text hover:underline">
                View all
              </Link>
            }
          >
            {latest ? (
              <BlockTxList block={latest} network={network} limit={6} />
            ) : lb.error ? (
              // The reason and Retry are in this panel's status line (or the page status above for a shared failure).
              <EmptyState title="Latest transactions unavailable">No transactions are shown until the latest block can be loaded.</EmptyState>
            ) : (
              <LoadingBlock rows={5} label="Loading the latest block" />
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5">
          <Panel
            title="Your workspace"
            description="Stored in this browser."
            actions={
              <Link href={withNetwork("/chain/saved", network)} className="text-[13px] font-medium text-accent-text hover:underline">
                Open
              </Link>
            }
          >
            <dl className="grid grid-cols-2 gap-3">
              <div className="rounded-lg bg-surface-2 p-3">
                <dt className="text-[12px] text-ink-3">Saved investigations</dt>
                <dd className="mt-1 text-xl font-semibold tabular">{investigations.length}</dd>
              </div>
              <div className="rounded-lg bg-surface-2 p-3">
                <dt className="text-[12px] text-ink-3">Recent lookups</dt>
                <dd className="mt-1 text-xl font-semibold tabular">{history.length}</dd>
              </div>
            </dl>
            <div className="mt-4">
              <RecentLookups limit={5} />
            </div>
          </Panel>

          {network === "mainnet" ? (
            <Panel title="Start from an example" description="Real mainnet transactions covering different reconstruction paths.">
              <ul className="space-y-1">
                {EXAMPLES.map((e) => (
                  <li key={e.hash}>
                    <Link href={hrefTx(e.hash, network)} className="-mx-2 block rounded-lg px-2 py-2 hover:bg-surface-2">
                      <span className="block text-[13px] text-ink">{e.label}</span>
                      <span className="font-mono text-[11.5px] text-ink-3">
                        {e.hash.slice(0, 14)}…{e.hash.slice(-6)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : (
            <Panel title="Testnet">
              <EmptyState title="You are on Robinhood Chain Testnet">Examples are mainnet transactions. Search any testnet hash, address or block.</EmptyState>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
