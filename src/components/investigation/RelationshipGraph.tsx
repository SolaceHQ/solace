"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { NetworkId } from "@/config/chains";
import type { Counterparty } from "@/lib/reconstruct/wallet";
import { hrefAddress } from "@/lib/client/network";
import { shortHex } from "@/lib/format/units";

/**
 * Radial graph of observed token-transfer relationships. Edge width scales with
 * transfer count. Every edge is a verified observation in the scanned range,
 * never an ownership claim.
 */
export function RelationshipGraph({ center, counterparties, network, kinds }: { center: string; counterparties: Counterparty[]; network: NetworkId; kinds: Record<string, string> }) {
  const router = useRouter();
  const [hover, setHover] = useState<string | null>(null);
  const nodes = counterparties.slice(0, 16);
  if (!nodes.length) return null;
  const W = 640;
  const H = 420;
  const cx = W / 2;
  const cy = H / 2;
  const R = 160;
  const max = Math.max(...nodes.map((n) => n.inCount + n.outCount));
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Transfer relationships between ${center} and ${nodes.length} counterparties`}>
        {nodes.map((n, i) => {
          const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
          const x = cx + Math.cos(a) * R;
          const y = cy + Math.sin(a) * R;
          const total = n.inCount + n.outCount;
          const w = 1 + (total / max) * 5;
          const dim = hover && hover !== n.address;
          const stroke = n.outCount && n.inCount ? "var(--text-2)" : n.outCount ? "var(--danger)" : "var(--accent-text)";
          return (
            <g
              key={n.address}
              opacity={dim ? 0.25 : 1}
              onMouseEnter={() => setHover(n.address)}
              onMouseLeave={() => setHover(null)}
              onClick={() => !n.isZero && router.push(hrefAddress(n.address, network))}
              onKeyDown={(e) => e.key === "Enter" && !n.isZero && router.push(hrefAddress(n.address, network))}
              tabIndex={n.isZero ? -1 : 0}
              role={n.isZero ? undefined : "link"}
              aria-label={`${n.address}: ${n.inCount} in, ${n.outCount} out`}
              className={n.isZero ? "" : "cursor-pointer focus:outline-none"}
            >
              <line x1={cx} y1={cy} x2={x} y2={y} stroke={stroke} strokeWidth={w} strokeOpacity={0.55} />
              <circle cx={x} cy={y} r={kinds[n.address] === "contract" ? 7 : 6} fill="var(--surface)" stroke={stroke} strokeWidth={1.75} />
              <text x={x} y={y + (Math.sin(a) >= 0 ? 22 : -14)} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fill="var(--text-2)">
                {n.isZero ? "zero (mint/burn)" : shortHex(n.address, 6, 4)}
              </text>
              <text x={x} y={y + (Math.sin(a) >= 0 ? 35 : -27)} textAnchor="middle" fontSize="10" fill="var(--text-3)">
                {n.inCount} in · {n.outCount} out
              </text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={11} fill="var(--accent)" />
        <text x={cx} y={cy + 28} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fill="var(--text)" fontWeight={600}>
          {shortHex(center, 6, 4)}
        </text>
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-accent-text" /> Inbound only
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-danger" /> Outbound only
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-ink-2" /> Both directions
        </span>
        <span>Edge width: transfer count. Top {nodes.length} counterparties shown.</span>
      </figcaption>
    </figure>
  );
}
