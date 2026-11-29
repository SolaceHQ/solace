"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { explorerLink, rpcSourceLabel } from "@/config/chains";
import { fallbackReasonText } from "@/components/ui/LiveStatus";
import { FinalityPanel } from "@/components/investigation/FinalityPanel";
import { SaveInvestigation } from "@/components/investigation/SaveInvestigation";
import { PageHeader } from "@/components/layout/PageHeader";
import { BlockTxList } from "@/components/investigation/BlockTxList";
import { Mono, ProvenanceBadge, TimeAgo } from "@/components/ui/data";
import { CopyButton, cx, ErrorState, ExternalLink, KV, LoadingBlock, Panel } from "@/components/ui/primitives";
import { hrefBlock, useNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import { formatAmount, formatUtc } from "@/lib/format/units";
import type { BlockReport } from "@/lib/services/block";

export function BlockView() {
  const { id } = useParams<{ id: string }>();
  const network = useNetwork();
  const valid = id === "latest" || /^\d{1,12}$/.test(id ?? "");
  const { data: b, error, loading, reload } = useApi<BlockReport>(valid ? `/api/v1/block/${id}?network=${network}` : null);
  const num = id === "latest" ? (b?.number ?? 0) : Number(id);
  const nav = (
    <div className="flex flex-wrap gap-2">
      {b && <SaveInvestigation kind="block" refId={String(b.number)} network={network} defaultTitle={`Block #${b.number.toLocaleString("en-US")}`} summary={`${b.transactions.length} transactions`} />}
      <Link
        href={hrefBlock(Math.max(0, num - 1), network)}
        aria-disabled={num <= 0}
        className="inline-flex h-8 items-center gap-1 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] font-medium hover:bg-surface-2"
      >
        <ChevronLeft className="size-3.5" strokeWidth={1.75} /> Previous
      </Link>
      {b && num < b.head && (
        <Link href={hrefBlock(num + 1, network)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] font-medium hover:bg-surface-2">
          Next <ChevronRight className="size-3.5" strokeWidth={1.75} />
        </Link>
      )}
    </div>
  );
  if (!valid) return <ErrorState title="Invalid block number" message="Enter a non-negative block number." />;
  return (
    <>
      <PageHeader eyebrow="Block" title={<span className="tabular">#{num.toLocaleString("en-US")}</span>} actions={nav} description={b && <TimeAgo ts={b.timestamp} />} />
      {error && <ErrorState message={error.message} code={error.code} onRetry={error.code === "NOT_FOUND" ? undefined : reload} />}
      {loading && !b && <LoadingBlock rows={8} />}
      {b && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <Panel title="Transactions" description={`${b.transactions.length} included${b.receiptsAvailable ? "" : ". Receipts unavailable, status not shown."}`}>
            <BlockTxList block={b} network={network} />
          </Panel>
          <div className="space-y-5">
          <Panel title="Block facts" actions={<ProvenanceBadge value="verified" />}>
            <dl className="grid grid-cols-2 gap-4 xl:grid-cols-1">
              <KV label="Timestamp">{formatUtc(b.timestamp)}</KV>
              <KV label="Hash" className="col-span-2 xl:col-span-1">
                <span className="flex items-center gap-1">
                  <Mono className="min-w-0 break-all">{b.hash}</Mono>
                  <CopyButton value={b.hash} />
                  <ExternalLink href={explorerLink(network, "block", String(b.number))} className="size-7 justify-center" />
                </span>
              </KV>
              <KV label="Gas used">
                <span className="tabular">{Number(b.gasUsed).toLocaleString("en-US")}</span>
              </KV>
              <KV label="Base fee">{b.baseFeePerGas ? <span className="tabular">{formatAmount(b.baseFeePerGas, 9, 4)} gwei</span> : "n/a"}</KV>
              <KV label="L1 block reference">{b.l1BlockNumber !== null ? <span className="tabular">{b.l1BlockNumber.toLocaleString("en-US")}</span> : "n/a"}</KV>
              <KV label="Blocks since">
                <span className="tabular">{(b.head - b.number).toLocaleString("en-US")}</span>
                <span className="block text-[12px] text-ink-3">L2 blocks, not a finality measure</span>
              </KV>
              <KV label="Source" className="col-span-2 xl:col-span-1">
                <span data-testid="block-source" data-source={b.source.role}>
                  <Mono className="break-all">{b.source.rpcHost}</Mono>
                  <span className={cx("block text-[12px]", b.source.fallbackReason || !rpcSourceLabel(network, b.source.rpcHost).official ? "font-medium text-warn" : "text-ink-3")}>
                    {b.source.fallbackReason
                      ? `Fallback source. The primary RPC ${fallbackReasonText(b.source.fallbackReason)}.`
                      : rpcSourceLabel(network, b.source.rpcHost).label}
                  </span>
                </span>
              </KV>
            </dl>
          </Panel>
          <FinalityPanel block={b.number} network={network} subject="block" />
          </div>
        </div>
      )}
    </>
  );
}
