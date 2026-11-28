"use client";
import Link from "next/link";
import { ArrowLeftRight, Boxes, Wallet } from "lucide-react";
import { NETWORKS } from "@/config/chains";
import { hrefAddress, hrefBlock, hrefTx } from "@/lib/client/network";
import { useHistory, type EntityKindRef } from "@/lib/client/storage";
import { shortHex } from "@/lib/format/units";
import { EmptyState } from "@/components/ui/primitives";

const ICON = { tx: ArrowLeftRight, address: Wallet, block: Boxes };

export function RecentLookups({ kind, limit = 8 }: { kind?: EntityKindRef; limit?: number }) {
  const items = useHistory().filter((h) => !kind || h.kind === kind).slice(0, limit);
  if (!items.length) return <EmptyState title="Nothing investigated yet">Lookups you make are listed here. Stored only in this browser.</EmptyState>;
  return (
    <ul className="space-y-1">
      {items.map((h) => {
        const Icon = ICON[h.kind];
        const href = h.kind === "tx" ? hrefTx(h.ref, h.network) : h.kind === "address" ? hrefAddress(h.ref, h.network) : hrefBlock(h.ref, h.network);
        return (
          <li key={`${h.kind}:${h.ref}:${h.network}`}>
            <Link href={href} className="-mx-2 flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-surface-2">
              <Icon className="mt-0.5 size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0">
                <span className="block truncate text-[13px] text-ink">{h.title}</span>
                <span className="block font-mono text-[11.5px] text-ink-3">
                  {h.kind === "block" ? `#${h.ref}` : shortHex(h.ref, 8, 6)}
                  {h.network !== "mainnet" && ` · ${NETWORKS[h.network].shortName}`}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
