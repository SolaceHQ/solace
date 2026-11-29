"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import type { WalletHistory as History } from "@/lib/services/history";
import type { TransferRecord } from "@/lib/chain/providers/types";
import type { TokenMeta } from "@/lib/reconstruct/types";
import { apiGet, type ApiFailure } from "@/lib/client/useApi";
import { AddressLink, ProvenanceBadge, TimeAgo, TokenAmount, TxHash } from "@/components/ui/data";
import { Badge, Button, EmptyState, ErrorState, LoadingBlock, cx } from "@/components/ui/primitives";

const CATEGORY: Record<TransferRecord["category"], string> = { external: "ETH", internal: "Internal ETH", erc20: "Token", erc721: "NFT", erc1155: "Multi-token" };

/**
 * Full transfer history from the optional indexed provider (one direction per stream so pages stay
 * strictly ordered). Calls onUnavailable with the reason when the provider cannot serve it.
 */
export function WalletHistory({ address, network, onUnavailable }: { address: string; network: NetworkId; onUnavailable: (reason: string) => void }) {
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [records, setRecords] = useState<TransferRecord[]>([]);
  const [tokens, setTokens] = useState<Record<string, TokenMeta>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "more" | "error">("loading");
  const [error, setError] = useState<ApiFailure | null>(null);
  /** The request that failed, so Retry repeats exactly it (and keeps pages already loaded). */
  const [failed, setFailed] = useState<{ dir: "in" | "out"; from: string | null; append: boolean } | null>(null);
  // Only the latest request may update the list: a slow response for the previous direction (or a
  // superseded page) is dropped, so outgoing rows can never appear under "Incoming".
  const seq = useRef(0);

  const load = async (dir: "in" | "out", from: string | null, append: boolean) => {
    const mine = ++seq.current;
    setState(append ? "more" : "loading");
    setError(null);
    if (!append) {
      // A new stream starts empty: rows of the other direction must not linger under this one's labels.
      setRecords([]);
      setCursor(null);
    }
    try {
      const h = await apiGet<History>(`/api/v1/address/${address}/history?network=${network}&direction=${dir}${from ? `&cursor=${encodeURIComponent(from)}` : ""}`);
      if (mine !== seq.current) return;
      if (!h.available) {
        onUnavailable(h.detail);
        return;
      }
      setRecords((r) => (append ? [...r, ...h.records] : h.records));
      setTokens((t) => ({ ...t, ...h.tokens }));
      setCursor(h.nextCursor);
      setNotes(h.notes);
      setFailed(null);
      setState("ready");
    } catch (e) {
      if (mine !== seq.current) return;
      setError(e as ApiFailure);
      setFailed({ dir, from, append });
      setState("error");
    }
  };

  useEffect(() => {
    // Fetch on mount and whenever the stream direction changes (data synchronisation with the API).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(direction, null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction, address, network]);

  return (
    <div data-testid="wallet-history">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(["out", "in"] as const).map((d) => (
          <button
            key={d}
            aria-pressed={direction === d}
            onClick={() => setDirection(d)}
            className={cx("h-8 rounded-full border px-3 text-[13px]", direction === d ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
          >
            {d === "out" ? "Outgoing" : "Incoming"}
          </button>
        ))}
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-ink-3">
          Source: Alchemy Transfers API <ProvenanceBadge value="indexed" />
        </span>
      </div>
      {state === "loading" && <LoadingBlock rows={6} label="Loading history" />}
      {state === "error" && error && (
        <ErrorState
          title={failed?.append ? "Could not load older transfers" : undefined}
          message={error.message}
          code={error.code}
          onRetry={() => (failed ? load(failed.dir, failed.from, failed.append) : load(direction, null, false))}
        />
      )}
      {(state === "ready" || state === "more") && records.length === 0 && <EmptyState title={`No ${direction === "out" ? "outgoing" : "incoming"} transfers indexed for this address`} />}
      {records.length > 0 && state !== "loading" && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {records.map((t) => (
            <li key={t.uniqueId} className="flex flex-col gap-1.5 px-3 py-2.5 md:flex-row md:items-center md:gap-3" data-category={t.category}>
              <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full", direction === "in" ? "bg-accent-soft text-accent-text" : "bg-danger-soft text-danger")} aria-label={direction === "in" ? "Incoming" : "Outgoing"}>
                {direction === "in" ? <ArrowDownLeft className="size-3.5" strokeWidth={2} /> : <ArrowUpRight className="size-3.5" strokeWidth={2} />}
              </span>
              <span className="min-w-0 flex-1 text-sm">
                {t.category === "erc721" || t.category === "erc1155" ? (
                  <span>
                    {t.category === "erc1155" ? `${t.amount} × ` : ""}#{t.tokenId} <span className="text-ink-2">{t.token ? (tokens[t.token]?.symbol ?? "") : ""}</span>
                  </span>
                ) : (
                  <TokenAmount amount={t.amount} token={t.token} tokens={tokens} />
                )}
                <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
                  <Badge tone={t.category === "internal" ? "warn" : "neutral"}>{CATEGORY[t.category]}</Badge>
                  {direction === "out" ? "to" : "from"} {(direction === "out" ? t.to : t.from) ? <AddressLink address={(direction === "out" ? t.to : t.from)!} network={network} copy={false} /> : "contract creation"}
                </span>
              </span>
              <span className="text-[13px]">
                <TxHash hash={t.hash} network={network} copy={false} />
              </span>
              <span className="text-[12px] text-ink-3 md:w-28 md:text-right">{t.timestamp ? <TimeAgo ts={t.timestamp} /> : <span className="tabular">block {t.blockNumber.toLocaleString("en-US")}</span>}</span>
            </li>
          ))}
        </ul>
      )}
      {cursor && state !== "loading" && (
        <div className="mt-3 text-center">
          <Button size="sm" onClick={() => load(direction, cursor, true)} disabled={state === "more"}>
            {state === "more" ? "Loading…" : "Load older transfers"}
          </Button>
        </div>
      )}
      {notes.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-4 text-[12px] text-ink-3">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
