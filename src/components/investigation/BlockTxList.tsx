"use client";
import { useState } from "react";
import type { NetworkId } from "@/config/chains";
import type { BlockReport } from "@/lib/services/block";
import { AddressLink, StatusBadge, TokenAmount, TxHash } from "@/components/ui/data";
import { Badge, EmptyState } from "@/components/ui/primitives";

/** Transactions in a block. ArbOS system transactions are hidden by default but never removed. */
export function BlockTxList({ block, network, limit }: { block: BlockReport; network: NetworkId; limit?: number }) {
  const [showSystem, setShowSystem] = useState(false);
  const systemCount = block.transactions.filter((t) => t.isSystem).length;
  const rows = block.transactions.filter((t) => showSystem || !t.isSystem).slice(0, limit);
  return (
    <div>
      {systemCount > 0 && (
        <label className="mb-3 flex items-center gap-2 text-[13px] text-ink-2">
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} className="size-4 accent-[var(--accent)]" />
          Show {systemCount} ArbOS system transaction{systemCount > 1 ? "s" : ""}
        </label>
      )}
      {rows.length === 0 ? (
        <EmptyState title="No user transactions in this block">{systemCount ? "Only ArbOS system transactions were included." : null}</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {rows.map((t) => (
            <li key={t.hash} className="flex flex-col gap-1.5 px-3 py-2.5 md:flex-row md:items-center md:gap-3">
              <span className="w-8 shrink-0 font-mono text-[11px] text-ink-3">#{t.index}</span>
              <span className="min-w-0 md:w-56">
                <TxHash hash={t.hash} network={network} copy={false} />
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-[12px] text-ink-3">
                <AddressLink address={t.from} network={network} copy={false} /> →{" "}
                {t.to ? <AddressLink address={t.to} network={network} copy={false} /> : <span>contract creation</span>}
                {t.method ? <Badge>{t.method}</Badge> : t.selector ? <Badge className="font-mono">{t.selector}</Badge> : null}
                {t.isSystem && <Badge tone="warn">system</Badge>}
              </span>
              <span className="flex items-center gap-2 text-[12px]">
                {t.value !== "0" && <TokenAmount amount={t.value} token={null} tokens={{}} />}
                {t.logCount !== null && <span className="tabular text-ink-3">{t.logCount} logs</span>}
                <StatusBadge status={t.status} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
