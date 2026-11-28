"use client";
import { AlertTriangle, BadgeCheck, Info } from "lucide-react";
import type { TokenMeta } from "@/lib/reconstruct/types";
import { cx } from "./primitives";

/**
 * Compact identity marker next to a token symbol.
 * Official: address is in Robinhood's published list/registry. Risk: imitates an official token.
 * Unverified tokens get no marker; their symbol tooltip already says it is self-reported.
 */
export function TokenBadge({ token, className }: { token: TokenMeta | null | undefined; className?: string }) {
  const id = token?.identity;
  if (!id || id.status === "unverified") return null;
  if (id.status === "official") {
    const failed = id.checks.some((c) => c.ok === false);
    const label = failed
      ? "Official address, but an on-chain check failed. See the token page."
      : `Official Robinhood Chain token (${id.official?.kind === "stock-token" ? "stock token, asset registry" : "Robinhood docs"})`;
    return (
      <span title={label} aria-label={label} className={cx("inline-flex shrink-0", className)} data-identity={failed ? "official-check-failed" : "official"}>
        <BadgeCheck className={cx("size-3.5", failed ? "text-warn" : "text-accent-text")} strokeWidth={2} />
      </span>
    );
  }
  const level = id.risk?.level ?? "notice";
  const label = id.risk?.summary ?? "Possible imitation of an official token";
  const Icon = level === "notice" ? Info : AlertTriangle;
  return (
    <span title={label} aria-label={`Warning: ${label}`} className={cx("inline-flex shrink-0", className)} data-identity={`risk-${level}`}>
      <Icon className={cx("size-3.5", level === "high" ? "text-danger" : level === "medium" ? "text-warn" : "text-ink-3")} strokeWidth={2} />
    </span>
  );
}
