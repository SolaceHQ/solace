"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2, CircleSlash, Database, FileCode2, Lightbulb, ShieldCheck, Sigma, User, XCircle } from "lucide-react";
import type { Confidence, EntityKind, Provenance, TokenMeta } from "@/lib/reconstruct/types";
import { explorerLink, type NetworkId } from "@/config/chains";
import { hrefAddress, hrefTx } from "@/lib/client/network";
import { formatAmount, formatUtc, shortHex, timeAgo } from "@/lib/format/units";
import { CopyButton, ExternalLink, cx } from "./primitives";
import { TokenBadge } from "./TokenBadge";

const PROV: Record<Provenance, { label: string; icon: typeof ShieldCheck; cls: string; help: string }> = {
  verified: { label: "Verified", icon: ShieldCheck, cls: "text-accent-text bg-accent-soft", help: "Raw on-chain data read directly from Robinhood Chain over RPC (block, transaction, receipt or event log)." },
  derived: { label: "Derived", icon: Sigma, cls: "text-info bg-info-soft", help: "Computed deterministically from verified chain data." },
  inferred: { label: "Inferred", icon: Lightbulb, cls: "text-warn bg-warn-soft", help: "Interpretation of verified data. See evidence and confidence." },
  indexed: { label: "Indexed", icon: Database, cls: "text-ink-2 bg-surface-2 ring-1 ring-inset ring-line-strong", help: "Reported by a third-party index (Alchemy). Not independently confirmed on chain." },
  unavailable: { label: "Unavailable", icon: CircleSlash, cls: "text-ink-3 bg-surface-2", help: "The data source cannot provide this." },
};

export function ProvenanceBadge({ value, compact }: { value: Provenance; compact?: boolean }) {
  const p = PROV[value];
  const Icon = p.icon;
  return (
    <span title={p.help} className={cx("inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium", p.cls)}>
      <Icon className="size-3" strokeWidth={2} aria-hidden />
      {compact ? <span className="sr-only">{p.label}</span> : p.label}
    </span>
  );
}

export function ConfidenceBadge({ value }: { value: Confidence }) {
  const bars = value === "high" ? 3 : value === "medium" ? 2 : 1;
  return (
    <span
      title={`${value[0].toUpperCase()}${value.slice(1)} confidence`}
      className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded bg-surface-2 px-1.5 text-[11px] font-medium text-ink-2"
    >
      <span className="flex items-end gap-[2px]" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={cx("w-[3px] rounded-sm", i <= bars ? "bg-ink-2" : "bg-line-strong")} style={{ height: 4 + i * 2 }} />
        ))}
      </span>
      {value[0].toUpperCase() + value.slice(1)}
    </span>
  );
}

export function StatusBadge({ status }: { status: "success" | "reverted" | "unknown" | "pending" }) {
  if (status === "success")
    return (
      <span className="inline-flex h-6 items-center gap-1 rounded-md bg-accent-soft px-2 text-[12px] font-medium text-accent-text">
        <CheckCircle2 className="size-3.5" strokeWidth={2} aria-hidden /> Success
      </span>
    );
  if (status === "reverted")
    return (
      <span className="inline-flex h-6 items-center gap-1 rounded-md bg-danger-soft px-2 text-[12px] font-medium text-danger">
        <XCircle className="size-3.5" strokeWidth={2} aria-hidden /> Reverted
      </span>
    );
  return <span className="inline-flex h-6 items-center rounded-md bg-surface-2 px-2 text-[12px] font-medium text-ink-3">{status === "pending" ? "Pending" : "Unknown"}</span>;
}

export function Mono({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cx("font-mono text-[12.5px] tracking-tight", className)}>
      {children}
    </span>
  );
}

export function TxHash({ hash, network, full, copy = true }: { hash: string; network: NetworkId; full?: boolean; copy?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-0.5">
      <Link href={hrefTx(hash, network)} className="min-w-0 truncate text-accent-text hover:underline underline-offset-2">
        <Mono title={hash}>{full ? hash : shortHex(hash, 10, 6)}</Mono>
      </Link>
      {copy && <CopyButton value={hash} label="Copy transaction hash" />}
    </span>
  );
}

export function AddressLink({
  address,
  network,
  token,
  kind,
  full,
  copy = true,
  explorer,
  className,
}: {
  address: string;
  network: NetworkId;
  token?: TokenMeta | null;
  kind?: EntityKind;
  full?: boolean;
  copy?: boolean;
  explorer?: boolean;
  className?: string;
}) {
  const isZero = /^0x0{40}$/.test(address);
  if (isZero)
    return (
      <span className={cx("inline-flex items-center gap-1 text-ink-3", className)} title="Zero address: used for mints and burns">
        <Mono>0x0000…0000</Mono>
        <span className="text-[11px]">(zero)</span>
      </span>
    );
  const Icon = kind === "contract" ? FileCode2 : kind === "eoa" || kind === "delegated" ? User : null;
  return (
    <span className={cx("inline-flex min-w-0 max-w-full items-center gap-0.5", className)}>
      {Icon && (
        <Icon
          className="mr-0.5 size-3.5 shrink-0 text-ink-3"
          strokeWidth={1.75}
          aria-label={kind === "contract" ? "Contract" : kind === "delegated" ? "Wallet with EIP-7702 delegation" : "Wallet (no bytecode)"}
        />
      )}
      <Link href={hrefAddress(address, network)} className="min-w-0 truncate text-accent-text hover:underline underline-offset-2">
        <Mono title={address}>{full ? address : shortHex(address, 6, 4)}</Mono>
      </Link>
      {token?.symbol && (
        <span
          className={cx(
            "ml-1 inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-[11px]",
            token.identity?.status === "impersonation-risk" && token.identity.risk?.level !== "notice" ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-2",
          )}
          title={token.identity?.status === "official" ? `Official token: ${token.identity.official?.name}` : `Self-reported token symbol${token.name ? `: ${token.name}` : ""}`}
        >
          {token.symbol}
          <TokenBadge token={token} />
        </span>
      )}
      {copy && <CopyButton value={address} label="Copy address" />}
      {explorer && <ExternalLink href={explorerLink(network, "address", address)} className="size-7 justify-center" />}
    </span>
  );
}

export const KIND_LABEL: Record<EntityKind, string> = {
  eoa: "Wallet",
  delegated: "Wallet (EIP-7702 delegated)",
  contract: "Contract",
  unknown: "Unknown",
};

export function TokenAmount({
  amount,
  token,
  tokens,
  nativeSymbol = "ETH",
  signed,
}: {
  amount: string;
  token: string | null;
  tokens: Record<string, TokenMeta>;
  nativeSymbol?: string;
  signed?: boolean;
}) {
  const meta = token ? tokens[token] : null;
  const decimals = token ? (meta?.decimals ?? null) : 18;
  const sym = token ? (meta?.symbol ?? shortHex(token, 6, 4)) : nativeSymbol;
  const neg = amount.startsWith("-");
  const text = formatAmount(amount, decimals);
  return (
    <span
      className={cx("tabular whitespace-nowrap", signed && (neg ? "text-danger" : "text-accent-text"))}
      title={`${amount} raw${decimals !== null ? `, ${decimals} decimals` : ", decimals unknown"}`}
    >
      {signed && !neg ? "+" : ""}
      {text}{" "}
      <span className={cx("inline-flex items-center gap-0.5", !signed && "text-ink-2")}>
        {sym}
        <TokenBadge token={meta} />
      </span>
    </span>
  );
}

/** Relative time that re-renders and only renders on the client (avoids hydration drift). */
export function TimeAgo({ ts, className }: { ts: number; className?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // Client-only clock; setState in effect is intentional to avoid SSR mismatch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  if (!ts) return <span className={className}>Unknown</span>;
  return (
    <time dateTime={new Date(ts * 1000).toISOString()} title={formatUtc(ts)} className={cx("tabular", className)}>
      {now === null ? formatUtc(ts) : timeAgo(ts, now)}
    </time>
  );
}
