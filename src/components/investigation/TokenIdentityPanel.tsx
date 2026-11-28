"use client";
import { AlertTriangle, BadgeCheck, CheckCircle2, CircleHelp, XCircle } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import type { TokenMeta, TokenRegistryInfo } from "@/lib/reconstruct/types";
import { AddressLink, ProvenanceBadge } from "@/components/ui/data";
import { ExternalLink, Panel, cx } from "@/components/ui/primitives";

const SOURCE_LABEL = {
  "robinhood-docs": "Robinhood documentation (Token Contracts)",
  "robinhood-registry": "Robinhood asset registry (live)",
  "robinhood-registry-snapshot": "Robinhood asset registry (bundled snapshot)",
} as const;

/** Official-identity verdict for a token contract, with every check and its source. */
export function TokenIdentityPanel({ token, network, registry }: { token: TokenMeta; network: NetworkId; registry: TokenRegistryInfo | null }) {
  const id = token.identity;
  if (!id) return null;
  const registryLine = registry
    ? registry.source === "snapshot"
      ? `Compared against ${registry.officialCount} official tokens from the registry snapshot of ${registry.snapshotDate} (live registry unavailable).`
      : `Compared against ${registry.officialCount} official tokens (registry fetched ${registry.fetchedAt ? new Date(registry.fetchedAt).toLocaleString() : "recently"}).`
    : null;

  if (id.status === "official" && id.official) {
    const o = id.official;
    const failed = id.checks.some((c) => c.ok === false);
    return (
      <Panel
        title={
          <span className="flex items-center gap-2">
            <BadgeCheck className={cx("size-5", failed ? "text-warn" : "text-accent-text")} strokeWidth={1.75} aria-hidden />
            {failed ? "Official address, check failed" : "Official Robinhood Chain token"}
          </span>
        }
        description={o.kind === "stock-token" ? "Robinhood stock token" : "Core Robinhood Chain token"}
        actions={<ProvenanceBadge value="verified" />}
      >
        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-[12px] text-ink-3">Official symbol</dt>
            <dd className="mt-1 text-sm font-medium">{o.symbol}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-3">Official name</dt>
            <dd className="mt-1 text-sm">{o.name}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-3">Source</dt>
            <dd className="mt-1 flex items-center gap-1 text-sm">
              {SOURCE_LABEL[o.source]} <ExternalLink href={o.sourceUrl} />
            </dd>
          </div>
          {o.multiplier && (
            <div>
              <dt className="text-[12px] text-ink-3">Shares per token (registry)</dt>
              <dd className="mt-1 text-sm tabular" title={o.multiplier}>{o.multiplier.replace(/(\.\d{6})\d+$/, "$1")}</dd>
            </div>
          )}
        </dl>
        <Checks checks={id.checks} />
        {registryLine && <p className="mt-3 text-[12px] text-ink-3">{registryLine}</p>}
      </Panel>
    );
  }

  if (id.status === "impersonation-risk" && id.risk) {
    const tone = id.risk.level === "high" ? "danger" : id.risk.level === "medium" ? "warn" : "neutral";
    return (
      <section
        role={id.risk.level === "high" ? "alert" : undefined}
        className={cx("rounded-xl border p-4 sm:p-5", tone === "danger" ? "border-danger/30 bg-danger-soft/50" : tone === "warn" ? "border-warn/30 bg-warn-soft/50" : "border-line bg-surface")}
      >
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
          <AlertTriangle className={cx("size-5", tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : "text-ink-3")} strokeWidth={1.75} aria-hidden />
          {id.risk.level === "high" ? "Not an official token: imitates an official Robinhood Chain token" : id.risk.level === "medium" ? "Not an official Robinhood token" : "References an official token symbol"}
        </h2>
        <p className="mt-2 text-sm text-ink-2">{id.risk.summary}</p>
        {id.risk.matches.length > 0 && (
          <ul className="mt-3 space-y-1.5 text-sm">
            {id.risk.matches.map((m) => (
              <li key={m.official.address} className="flex flex-wrap items-center gap-1.5">
                <span className="text-ink-3">{m.reason === "same-name" ? "Same name as" : m.reason === "confusable-symbol" ? "Look-alike symbol of" : m.reason === "contains-symbol" ? "Contains symbol of" : "Same symbol as"}</span>
                <span className="font-medium">official {m.official.symbol}</span>
                <AddressLink address={m.official.address} network={network} />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[12px] text-ink-3">
          Robinhood&apos;s documentation: a token with a matching name or ticker at a different contract address is not the official token. Symbol and name above are self-reported by this contract.
          {registryLine ? ` ${registryLine}` : ""}
        </p>
      </section>
    );
  }

  return (
    <Panel title="Token identity" actions={<ProvenanceBadge value="unavailable" />}>
      <p className="text-sm text-ink-2">
        Not an official Robinhood Chain token, and it does not imitate one. Its symbol and name are self-reported by the contract and are not verified by any official source.
      </p>
      {registryLine && <p className="mt-2 text-[12px] text-ink-3">{registryLine}</p>}
    </Panel>
  );
}

function Checks({ checks }: { checks: NonNullable<TokenMeta["identity"]>["checks"] }) {
  return (
    <ul className="mt-4 space-y-1.5 border-t border-line pt-3 text-[13px]" aria-label="Identity checks">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2">
          {c.ok === true ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" strokeWidth={1.75} aria-label="Passed" />
          ) : c.ok === false ? (
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" strokeWidth={1.75} aria-label="Failed" />
          ) : (
            <CircleHelp className="mt-0.5 size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-label="Not evaluated" />
          )}
          <span className="text-ink-2">{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}
