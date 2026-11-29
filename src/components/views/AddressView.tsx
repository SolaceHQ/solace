"use client";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, Download, Repeat2, Search } from "lucide-react";
import { explorerLink, NETWORKS } from "@/config/chains";
import { PageHeader } from "@/components/layout/PageHeader";
import { AddressLink, Mono, ProvenanceBadge, StatusBadge, TimeAgo, TokenAmount, TxHash } from "@/components/ui/data";
import { Badge, Button, CopyButton, EmptyState, ErrorState, ExternalLink, KV, LoadingBlock, Menu, Panel, TabPanel, Tabs, cx } from "@/components/ui/primitives";
import { SaveInvestigation } from "@/components/investigation/SaveInvestigation";
import { WalletHistory } from "@/components/investigation/WalletHistory";
import { TokenIdentityPanel } from "@/components/investigation/TokenIdentityPanel";
import { RelationshipGraph } from "@/components/investigation/RelationshipGraph";
import { useNetwork } from "@/lib/client/network";
import { useApi } from "@/lib/client/useApi";
import { findInvestigation, recordHistory, useInvestigations, usePrefs } from "@/lib/client/storage";
import { download, walletReportMarkdown } from "@/lib/client/report";
import { formatAmount, formatSpan, formatUtc, shortHex } from "@/lib/format/units";
import type { WalletReport } from "@/lib/reconstruct/wallet";
import type { ExplorerResult } from "@/lib/services/explorer";

export function AddressView() {
  const { address: raw } = useParams<{ address: string }>();
  const address = (raw ?? "").toLowerCase();
  const network = useNetwork();
  const prefs = usePrefs();
  const valid = /^0x[0-9a-f]{40}$/.test(address);
  const [windows, setWindows] = useState<number | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const w = windows ?? prefs.walletWindows ?? 2;
  const url = valid ? `/api/v1/address/${address}?network=${network}&windows=${w}${before !== null ? `&before=${before}` : ""}` : null;
  const { data: r, error, loading, refreshing, reload } = useApi<WalletReport>(url);
  const [tab, setTab] = useState("transfers");
  const saved = findInvestigation(useInvestigations(), "address", address, network);

  useEffect(() => {
    if (r && before === null) recordHistory({ kind: "address", ref: address, network, title: r.token?.symbol ? `${r.token.symbol} token contract` : r.kind === "contract" ? "Contract" : "Wallet" });
  }, [r, address, network, before]);

  if (!valid) {
    return (
      <>
        <PageHeader eyebrow="Wallet investigation" title="Invalid address" />
        <ErrorState title="Invalid input" message="An address is 0x followed by 40 hexadecimal characters." />
      </>
    );
  }
  const n = NETWORKS[network];
  const counterpartyTotal = r ? (r.totals.counterparties ?? r.counterparties.length) : 0;

  // Scan controls are shared by the coverage panel and the error state, so a failed scan (for example
  // "Scan earlier" into a range with too many transfers) never leaves the user without a way back.
  const windowsControl = (
    <label className="flex items-center gap-2 text-[13px] text-ink-2">
      Windows
      <select
        value={w}
        onChange={(e) => {
          setWindows(Number(e.target.value));
          setBefore(null);
          setHistory([]);
        }}
        className="h-8 rounded-md border border-line-strong bg-surface px-2 text-[13px]"
      >
        {[1, 2, 3, 4].map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </label>
  );
  const newerButton = (
    <Button
      size="sm"
      disabled={!history.length || refreshing}
      onClick={() => {
        const h = [...history];
        const prev = h.pop();
        setHistory(h);
        setBefore(prev === undefined || prev === -1 ? null : prev);
      }}
    >
      <ChevronLeft className="size-3.5" strokeWidth={1.75} /> Newer
    </Button>
  );

  return (
    <>
      <PageHeader
        eyebrow="Wallet investigation"
        title={
          <span className="flex flex-wrap items-center gap-3">
            {r?.token?.symbol ? `${r.token.name ?? r.token.symbol}` : r?.kind === "contract" ? "Contract" : "Wallet"}
            {r?.token?.identity?.status === "official" && <Badge tone="success">Official token</Badge>}
            {r?.token?.identity?.status === "impersonation-risk" && r.token.identity.risk?.level !== "notice" && (
              <Badge tone={r.token.identity.risk?.level === "high" ? "danger" : "warn"}>{r.token.identity.risk?.level === "high" ? "Impersonation risk" : "Not official"}</Badge>
            )}
            {r && <Badge>{r.kind === "contract" ? "Contract" : r.kind === "eoa" ? "Externally owned" : r.kind === "delegated" ? "EIP-7702 delegated wallet" : "Unknown type"}</Badge>}
          </span>
        }
        description={
          <span className="flex min-w-0 items-center gap-1">
            <Mono className="break-all text-ink-2">{address}</Mono>
            <CopyButton value={address} label="Copy address" />
            <ExternalLink href={explorerLink(network, "address", address)} className="size-7 justify-center" />
          </span>
        }
        actions={
          r && (
            <>
              <Menu
                label="Export"
                icon={<Download className="size-3.5" strokeWidth={1.75} />}
                items={[
                  { label: "Markdown report", onSelect: () => download(`solace-wallet-${address.slice(0, 10)}.md`, walletReportMarkdown(r, saved?.note), "text/markdown") },
                  { label: "JSON report", onSelect: () => download(`solace-wallet-${address.slice(0, 10)}.json`, JSON.stringify(r, null, 2), "application/json") },
                ]}
              />
              <SaveInvestigation kind="address" refId={address} network={network} defaultTitle={`${r.token?.symbol ? `${r.token.symbol} contract` : r.kind === "contract" ? "Contract" : "Wallet"} ${shortHex(address)}`} summary={`${r.totals.transfers} transfers, ${counterpartyTotal} counterparties in scanned range`} />
            </>
          )
        }
      />

      {error && (
        <div className="mb-5 space-y-4">
          <ErrorState title="Wallet scan failed" message={error.message} code={error.code} onRetry={reload} />
          {!r && (
            <div className="flex flex-wrap items-center gap-3" data-testid="scan-error-controls">
              {windowsControl}
              {newerButton}
            </div>
          )}
          {!r && error.code === "RANGE_TOO_LARGE" && (
            <Panel title="Full history" description="The token-transfer scan could not cover this range. Indexed history does not have that limit.">
              <HistoryTab address={address} />
            </Panel>
          )}
        </div>
      )}
      {loading && !r && (
        <Panel title="Scanning transfer history">
          <p className="mb-4 text-[13px] text-ink-3">Querying Robinhood Chain logs in {w} window{w > 1 ? "s" : ""} of {n.maxLogBlockSpan.toLocaleString("en-US")} blocks…</p>
          <LoadingBlock rows={6} />
        </Panel>
      )}

      {r && (
        <div className={cx("space-y-5 transition-opacity", refreshing && "opacity-60")}>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel
              title="Account state"
              description={
                <span data-testid="account-state-retrieved">
                  State at the latest block when retrieved, <TimeAgo ts={Math.floor(Date.parse(r.source.fetchedAt) / 1000)} />.
                </span>
              }
              actions={<ProvenanceBadge value="verified" />}
            >
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <KV label={`${n.nativeSymbol} balance`}>
                  {r.balanceWei !== null ? (
                    <span className="tabular" title={`${r.balanceWei} wei`}>
                      {formatAmount(r.balanceWei, 18)} {n.nativeSymbol}
                    </span>
                  ) : (
                    <ProvenanceBadge value="unavailable" />
                  )}
                </KV>
                <KV label={r.kind === "contract" ? "Nonce (contracts created)" : "Nonce (transactions sent)"}>{r.nonce !== null ? <span className="tabular">{r.nonce.toLocaleString("en-US")}</span> : <ProvenanceBadge value="unavailable" />}</KV>
                <KV label="Account type">{r.kind === "contract" ? "Has bytecode" : r.kind === "eoa" ? "No bytecode" : r.kind === "delegated" ? "EOA with EIP-7702 delegation" : "Unknown"}</KV>
                {r.token && (
                  <KV label="Token metadata" className="col-span-2 sm:col-span-3">
                    {r.token.name ?? "No name"} ({r.token.symbol ?? "no symbol"}), {r.token.decimals ?? "unknown"} decimals
                    <span className="ml-1 text-[12px] text-ink-3">self-reported by the contract</span>
                  </KV>
                )}
              </dl>
            </Panel>

            <Panel
              title="Scan coverage"
              description="Activity below is limited to this block range."
              actions={windowsControl}
            >
              <dl className="grid grid-cols-2 gap-4">
                <KV label="From block">
                  <span className="tabular">{r.scan.fromBlock.toLocaleString("en-US")}</span>
                  {r.scan.fromTimestamp && <div className="text-[12px] text-ink-3">{formatUtc(r.scan.fromTimestamp)}</div>}
                </KV>
                <KV label="To block">
                  <span className="tabular">{r.scan.toBlock.toLocaleString("en-US")}</span>
                  {r.scan.toTimestamp && <div className="text-[12px] text-ink-3">{formatUtc(r.scan.toTimestamp)}</div>}
                </KV>
              </dl>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {newerButton}
                <Button
                  size="sm"
                  disabled={r.scan.nextBefore === null || refreshing}
                  onClick={() => {
                    setHistory((h) => [...h, before ?? -1]);
                    setBefore(r.scan.nextBefore);
                  }}
                >
                  Scan earlier <ChevronRight className="size-3.5" strokeWidth={1.75} />
                </Button>
                <span className="text-[12px] text-ink-3" data-testid="scan-span">
                  {(r.scan.toBlock - r.scan.fromBlock + 1).toLocaleString("en-US")} blocks
                  {r.scan.fromTimestamp && r.scan.toTimestamp ? `, ${formatSpan(r.scan.toTimestamp - r.scan.fromTimestamp)}` : ""}
                  {r.scan.complete ? ", back to the first block" : ""}
                </span>
              </div>
            </Panel>
          </div>

          {r.token?.identity && <TokenIdentityPanel token={r.token} network={network} registry={r.tokenRegistry} />}

          <Panel bodyClassName="pt-0">
            <Tabs
              value={tab}
              onChange={setTab}
              className="mb-5"
              tabs={[
                { id: "transfers", label: "Token transfers", count: r.totals.transfers },
                { id: "counterparties", label: "Counterparties", count: counterpartyTotal },
                { id: "flows", label: "Token flows", count: r.tokenFlows.length },
                { id: "history", label: "Full history" },
              ]}
            />
            {tab === "transfers" && (
              <TabPanel id="transfers">
                {r.transfersTruncated && (
                  <p role="note" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
                    Listing the most recent {r.totals.displayed.toLocaleString("en-US")} of {r.totals.transfers.toLocaleString("en-US")} transfers in range. Counterparties and token flows include all of them.
                  </p>
                )}
                <TransfersTable r={r} />
              </TabPanel>
            )}
            {tab === "counterparties" && (
              <TabPanel id="counterparties">
                <Counterparties r={r} />
              </TabPanel>
            )}
            {tab === "flows" && (
              <TabPanel id="flows">
                <Flows r={r} />
              </TabPanel>
            )}
            {tab === "history" && (
              <TabPanel id="history">
                <HistoryTab address={address} />
              </TabPanel>
            )}
          </Panel>

          <Panel title="Limitations">
            <ul className="list-disc space-y-2 pl-4 text-[13px] text-ink-2">
              {r.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
    </>
  );
}

function TransfersTable({ r }: { r: WalletReport }) {
  const network = useNetwork();
  const [dir, setDir] = useState<"all" | "in" | "out">("all");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const PAGE = 25;
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return r.transfers.filter(
      (t) =>
        (dir === "all" || t.direction === dir || t.direction === "self") &&
        (!s || t.counterparty.includes(s) || t.token.includes(s) || t.txHash.includes(s) || (r.tokens[t.token]?.symbol ?? "").toLowerCase().includes(s)),
    );
  }, [r, dir, q]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const p = Math.min(page, pages - 1);
  if (!r.transfers.length)
    return (
      <EmptyState title="No token transfers in this range">
        <span data-testid="transfers-empty">
          No ERC-20 or ERC-721 transfers to or from this address between blocks {r.scan.fromBlock.toLocaleString("en-US")} and {r.scan.toBlock.toLocaleString("en-US")}
          {r.scan.fromTimestamp && r.scan.toTimestamp ? ` (${formatSpan(r.scan.toTimestamp - r.scan.fromTimestamp)})` : ""}.{" "}
          {r.scan.complete
            ? "Token transfers were scanned back to the first block. Native ETH is not part of this scan; the Full history tab covers it."
            : "This is not the whole history: older activity is outside this range, and native ETH is not part of this scan. Use “Scan earlier”, more windows, or the Full history tab."}
        </span>
      </EmptyState>
    );
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(["all", "in", "out"] as const).map((d) => (
          <button
            key={d}
            aria-pressed={dir === d}
            onClick={() => {
              setDir(d);
              setPage(0);
            }}
            className={cx("h-8 rounded-full border px-3 text-[13px]", dir === d ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
          >
            {d === "all" ? "All" : d === "in" ? "Inbound" : "Outbound"}
          </button>
        ))}
        <label className="relative ml-auto w-full sm:w-72">
          <span className="sr-only">Filter transfers</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.75} />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(0);
            }}
            placeholder="Filter by counterparty, token or tx"
            className="h-8 w-full rounded-md border border-line-strong pl-8 pr-2 text-[13px] focus:border-accent focus:outline-none"
          />
        </label>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No transfers match these filters" />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {rows.slice(p * PAGE, p * PAGE + PAGE).map((t) => (
            <li key={`${t.txHash}:${t.logIndex}`} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:grid-cols-[auto_minmax(0,1.2fr)_minmax(0,1fr)_auto]">
              <span
                className={cx("flex size-7 items-center justify-center rounded-full", t.direction === "in" ? "bg-accent-soft text-accent-text" : t.direction === "out" ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-2")}
                aria-label={t.direction}
              >
                {t.direction === "in" ? <ArrowDownLeft className="size-3.5" strokeWidth={2} /> : t.direction === "out" ? <ArrowUpRight className="size-3.5" strokeWidth={2} /> : <Repeat2 className="size-3.5" strokeWidth={2} />}
              </span>
              <span className="min-w-0 text-sm">
                {t.standard === "erc721" ? (
                  <span>
                    NFT #{(t.tokenId ?? "").length > 12 ? `${(t.tokenId ?? "").slice(0, 10)}…` : t.tokenId} <span className="text-ink-2">{r.tokens[t.token]?.symbol ?? shortHex(t.token)}</span>
                  </span>
                ) : (
                  <TokenAmount amount={t.direction === "out" ? `-${t.amount}` : t.amount} token={t.token} tokens={r.tokens} signed={t.direction !== "self"} />
                )}
                <span className="mt-0.5 flex items-center gap-1 text-[12px] text-ink-3">
                  {t.direction === "in" ? "from" : "to"} <AddressLink address={t.counterparty} network={network} copy={false} kind={r.counterpartyKinds[t.counterparty]} />
                </span>
              </span>
              <span className="col-start-2 min-w-0 text-[13px] sm:col-start-auto">
                <TxHash hash={t.txHash} network={network} copy={false} />
              </span>
              <span className="col-start-2 text-[12px] text-ink-3 sm:col-start-auto sm:text-right">
                {t.timestamp ? <TimeAgo ts={t.timestamp} /> : <span className="tabular">block {t.blockNumber.toLocaleString("en-US")}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="mt-3 flex items-center justify-between text-[13px] text-ink-3">
          <span>
            {p * PAGE + 1} to {Math.min(rows.length, (p + 1) * PAGE)} of {rows.length}
          </span>
          <span className="flex gap-2">
            <Button size="sm" disabled={p === 0} onClick={() => setPage(p - 1)}>
              Previous
            </Button>
            <Button size="sm" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>
              Next
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

function Counterparties({ r }: { r: WalletReport }) {
  const network = useNetwork();
  if (!r.counterparties.length) return <EmptyState title="No counterparties in this range" />;
  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-line p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
          Observed transfer relationships <ProvenanceBadge value="verified" />
        </div>
        <RelationshipGraph center={r.address} counterparties={r.counterparties} network={network} kinds={r.counterpartyKinds} />
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="bg-surface-2 text-left text-[12px] text-ink-3">
            <tr>
              <th className="px-3 py-2 font-medium">Counterparty</th>
              <th className="px-3 py-2 text-right font-medium">In</th>
              <th className="px-3 py-2 text-right font-medium">Out</th>
              <th className="px-3 py-2 font-medium">Tokens</th>
              <th className="px-3 py-2 font-medium">Example tx</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {r.counterparties.map((c) => (
              <tr key={c.address}>
                <td className="px-3 py-2">
                  <AddressLink address={c.address} network={network} kind={r.counterpartyKinds[c.address]} />
                </td>
                <td className="px-3 py-2 text-right tabular">{c.inCount}</td>
                <td className="px-3 py-2 text-right tabular">{c.outCount}</td>
                <td className="px-3 py-2">
                  <span className="flex flex-wrap gap-1">
                    {c.tokens.slice(0, 4).map((t) => (
                      <Badge key={t}>{r.tokens[t]?.symbol ?? shortHex(t, 4, 3)}</Badge>
                    ))}
                    {c.tokens.length > 4 && <Badge>+{c.tokens.length - 4}</Badge>}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <TxHash hash={c.txHashes[0]} network={network} copy={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(r.totals.counterparties ?? r.counterparties.length) > r.counterparties.length && (
        <p role="note" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn" data-testid="counterparties-limited">
          Showing the {r.counterparties.length} most active of {(r.totals.counterparties ?? 0).toLocaleString("en-US")} counterparties in this range. Token flows and transfer counts include all of them.
        </p>
      )}
      <p className="text-[12px] text-ink-3">A counterparty is any address on the other side of a token transfer. Routers and pools appear here; this does not imply common ownership.</p>
    </div>
  );
}

function Flows({ r }: { r: WalletReport }) {
  const network = useNetwork();
  if (!r.tokenFlows.length) return <EmptyState title="No token flows in this range" />;
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full min-w-[600px] text-sm">
        <thead className="bg-surface-2 text-left text-[12px] text-ink-3">
          <tr>
            <th className="px-3 py-2 font-medium">Token</th>
            <th className="px-3 py-2 text-right font-medium">Received</th>
            <th className="px-3 py-2 text-right font-medium">Sent</th>
            <th className="px-3 py-2 text-right font-medium">
              <span className="inline-flex items-center gap-1.5">
                Net <ProvenanceBadge value="derived" compact />
              </span>
            </th>
            <th className="px-3 py-2 text-right font-medium">Transfers</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {r.tokenFlows.map((f) => {
            const d = f.standard === "erc721" ? 0 : (r.tokens[f.token]?.decimals ?? null);
            return (
              <tr key={f.token}>
                <td className="px-3 py-2">
                  <AddressLink address={f.token} network={network} token={r.tokens[f.token]} copy={false} />
                </td>
                <td className="px-3 py-2 text-right tabular">{formatAmount(f.inTotal, d)}</td>
                <td className="px-3 py-2 text-right tabular">{formatAmount(f.outTotal, d)}</td>
                <td className={cx("px-3 py-2 text-right tabular", f.net.startsWith("-") ? "text-danger" : f.net === "0" ? "" : "text-accent-text")}>
                  {!f.net.startsWith("-") && f.net !== "0" ? "+" : ""}
                  {formatAmount(f.net, d)}
                </td>
                <td className="px-3 py-2 text-right tabular text-ink-2">{f.transfers}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Indexed provider first; the explorer API is the fallback, with the reason stated. */
function HistoryTab({ address }: { address: string }) {
  const network = useNetwork();
  const [fallback, setFallback] = useState<string | null>(null);
  if (!fallback) return <WalletHistory address={address} network={network} onUnavailable={setFallback} />;
  return (
    <div>
      <p role="note" className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-ink-2" data-testid="history-fallback">
        Indexed history unavailable: {fallback} Showing the explorer API instead.
      </p>
      <ExplorerHistory address={address} />
    </div>
  );
}

function ExplorerHistory({ address }: { address: string }) {
  const network = useNetwork();
  const [page, setPage] = useState<Record<string, string> | null>(null);
  const [stack, setStack] = useState<(Record<string, string> | null)[]>([]);
  const qs = new URLSearchParams({ network, ...(page ?? {}) }).toString();
  const { data, error, loading, reload } = useApi<ExplorerResult>(`/api/v1/address/${address}/explorer?${qs}`);
  const host = new URL(NETWORKS[network].explorerApiUrl).host;
  return (
    <div>
      <p className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
        Source: Blockscout explorer API ({host}). Indexed by a third party, not read from the RPC.
      </p>
      {loading && <LoadingBlock rows={5} />}
      {error && <ErrorState message={error.message} code={error.code} onRetry={reload} />}
      {data && !data.available && (
        <ErrorState
          title="Explorer history unavailable"
          message={`${data.reason} Solace does not substitute data. Use the token transfer scan above, or open the address on the explorer directly.`}
          onRetry={reload}
        />
      )}
      {data && data.available && data.items.length === 0 && <EmptyState title="No transactions indexed for this address" />}
      {data && data.available && data.items.length > 0 && (
        <>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {data.items.map((t) => (
              <li key={t.hash} className="flex flex-col gap-1.5 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                <TxHash hash={t.hash} network={network} />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-[12px] text-ink-3">
                  {t.from && <AddressLink address={t.from} network={network} copy={false} />}→{t.to ? <AddressLink address={t.to} network={network} copy={false} /> : "creation"}
                  {t.method && <Badge>{t.method}</Badge>}
                </span>
                <span className="flex items-center gap-2 text-[12px]">
                  {t.value !== "0" && <TokenAmount amount={t.value} token={null} tokens={{}} />}
                  <StatusBadge status={t.status} />
                  {t.timestamp && <TimeAgo ts={Math.floor(new Date(t.timestamp).getTime() / 1000)} className="text-ink-3" />}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex justify-end gap-2">
            <Button
              size="sm"
              disabled={!stack.length}
              onClick={() => {
                const s = [...stack];
                setPage(s.pop() ?? null);
                setStack(s);
              }}
            >
              Previous
            </Button>
            <Button
              size="sm"
              disabled={!data.nextPageParams}
              onClick={() => {
                setStack((s) => [...s, page]);
                setPage(data.nextPageParams);
              }}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
