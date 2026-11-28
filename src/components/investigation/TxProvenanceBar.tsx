"use client";
import Link from "next/link";
import { NETWORKS, rpcSourceLabel, type NetworkId } from "@/config/chains";
import { STAGE_TEXT } from "@/lib/finality/classify";
import type { FinalityReport } from "@/lib/services/finality";
import type { TxReconstruction } from "@/lib/reconstruct/types";
import { useApi } from "@/lib/client/useApi";
import { hrefBlock } from "@/lib/client/network";
import { ProvenanceBadge } from "@/components/ui/data";
import { cx } from "@/components/ui/primitives";

function Item({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[11.5px] text-ink-3">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-[13px] text-ink">{children}</dd>
    </div>
  );
}

/**
 * Investigation trust strip: where this reconstruction came from and how settled it is.
 * Every value is read from the reconstruction or the finality endpoint; nothing is assumed.
 */
export function TxProvenanceBar({ r, network }: { r: TxReconstruction; network: NetworkId }) {
  const fin = useApi<FinalityReport>(`/api/v1/finality/${r.block.number}?network=${network}`);
  const src = rpcSourceLabel(network, r.source.rpcHost);
  const internal = r.sources?.internalTransfers;
  return (
    <section aria-label="Data provenance" className="mb-5 rounded-xl border border-line bg-surface px-4 py-3 sm:px-5" data-testid="tx-provenance">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-6">
        <Item label="Network">
          {NETWORKS[network].name}
          <span className="block text-[12px] text-ink-3">
            {NETWORKS[network].shortName}, chain ID {r.chainId}
          </span>
        </Item>
        <Item label="Block">
          <Link href={hrefBlock(r.block.number, network)} className="tabular text-accent-text hover:underline">
            #{r.block.number.toLocaleString("en-US")}
          </Link>
          <span className="block text-[12px] text-ink-3 tabular">{r.source.confirmations.toLocaleString("en-US")} L2 blocks since</span>
        </Item>
        <Item label="Finality" testId="tx-provenance-finality">
          {fin.data ? (
            fin.data.stage === "unknown" ? (
              <span className="text-ink-3">Could not be determined</span>
            ) : (
              STAGE_TEXT[fin.data.stage].title
            )
          ) : fin.error ? (
            <span className="text-ink-3">Unavailable ({fin.error.code})</span>
          ) : (
            <span className="text-ink-3">Checking…</span>
          )}
          {fin.data && <span className="block text-[12px] text-ink-3">Checked {new Date(fin.data.checkedAt).toLocaleTimeString()}</span>}
        </Item>
        <Item label="Chain data source" testId="tx-provenance-source">
          <span className={cx(!src.official && "font-medium text-warn")}>{src.official ? "Robinhood public RPC" : "Operator-configured RPC"}</span>
          <span className="block truncate font-mono text-[11.5px] text-ink-3" title={r.source.rpcHost}>
            {r.source.rpcHost}
          </span>
        </Item>
        <Item label="Internal ETH" testId="tx-provenance-internal">
          {internal?.status === "included" ? (
            <>Alchemy index (third party)</>
          ) : (
            <span className="text-ink-3">Not available</span>
          )}
          <span className="block text-[12px] text-ink-3">
            {internal?.status === "included" ? `${internal.count} movement${internal.count === 1 ? "" : "s"}, ${internal.confirmed} confirmed on chain` : "Contract-internal ETH is not shown"}
          </span>
        </Item>
        <Item label="Retrieved">
          {new Date(r.source.fetchedAt).toLocaleString()}
          <span className="block text-[12px] text-ink-3">Server read time</span>
        </Item>
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-3 text-[12px] text-ink-3" data-testid="evidence-legend">
        <span className="font-medium text-ink-2">Evidence labels:</span>
        <span className="inline-flex items-center gap-1">
          <ProvenanceBadge value="verified" /> raw on-chain data (block, receipt, logs)
        </span>
        <span className="inline-flex items-center gap-1">
          <ProvenanceBadge value="derived" /> computed from it
        </span>
        <span className="inline-flex items-center gap-1">
          <ProvenanceBadge value="inferred" /> interpretation, with evidence and confidence
        </span>
        <span className="inline-flex items-center gap-1">
          <ProvenanceBadge value="indexed" /> third-party index
        </span>
      </div>
    </section>
  );
}
