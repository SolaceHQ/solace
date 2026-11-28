"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Download, Link2 } from "lucide-react";
import { explorerLink, NETWORKS, rpcSourceLabel } from "@/config/chains";
import { PageHeader } from "@/components/layout/PageHeader";
import { AddressLink, Mono, ProvenanceBadge, StatusBadge, TimeAgo, TokenAmount } from "@/components/ui/data";
import { Button, CopyButton, ErrorState, ExternalLink, KV, LoadingBlock, Menu, Panel, Skeleton, TabPanel, Tabs } from "@/components/ui/primitives";
import { AssetFlow, CallData, Entities, Events, Interpretations, Timeline } from "@/components/investigation/TxSections";
import { RelatedTransactions } from "@/components/investigation/RelatedTransactions";
import { FinalityPanel } from "@/components/investigation/FinalityPanel";
import { TxProvenanceBar } from "@/components/investigation/TxProvenanceBar";
import { SaveInvestigation } from "@/components/investigation/SaveInvestigation";
import { hrefBlock, useNetwork } from "@/lib/client/network";
import { findInvestigation, recordHistory, useInvestigations } from "@/lib/client/storage";
import { download, txExportJson, txReportMarkdown, type ExportFinality, type ExportRelated, type Section, type TxExportExtras } from "@/lib/client/report";
import { apiGet, useApi, type ApiFailure } from "@/lib/client/useApi";
import { formatAmount, formatUtc } from "@/lib/format/units";
import type { TxReconstruction } from "@/lib/reconstruct/types";

export function TxView() {
  const { hash: rawHash } = useParams<{ hash: string }>();
  const hash = (rawHash ?? "").toLowerCase();
  const network = useNetwork();
  const valid = /^0x[0-9a-f]{64}$/.test(hash);
  const { data: r, error, loading, reload } = useApi<TxReconstruction>(valid ? `/api/v1/tx/${hash}?network=${network}` : null);
  const [tab, setTab] = useState("timeline");
  const [highlight, setHighlight] = useState<number | null>(null);
  const investigations = useInvestigations();
  const saved = findInvestigation(investigations, "tx", hash, network);

  useEffect(() => {
    if (r) recordHistory({ kind: "tx", ref: r.hash, network, title: r.interpretations[0]?.summary ?? "Transaction" });
  }, [r, network]);


  const [exporting, setExporting] = useState<string | null>(null);
  /** Fetch finality and related data at export time; failures become explicit "unavailable" sections. */
  const exportWith = async (write: (x: TxExportExtras) => void) => {
    if (!r) return;
    setExporting("Preparing export: checking finality and related transactions…");
    const section = async <T,>(url: string): Promise<Section<T>> => {
      try {
        return { status: "included", data: await apiGet<T>(url) };
      } catch (e) {
        return { status: "unavailable", reason: (e as ApiFailure)?.message ?? "Request failed." };
      }
    };
    const [finality, related] = await Promise.all([
      section<ExportFinality>(`/api/v1/finality/${r.block.number}?network=${network}`),
      section<ExportRelated>(`/api/v1/tx/${hash}/related?network=${network}`),
    ]);
    write({ finality, related });
    const missing = [finality.status === "unavailable" && "finality", related.status === "unavailable" && "related transactions"].filter(Boolean);
    setExporting(missing.length ? `Exported. Unavailable sections are marked in the file: ${missing.join(", ")}.` : "Exported with finality and related transactions.");
    setTimeout(() => setExporting(null), 5000);
  };

  const jumpToLog = (i: number) => {
    setTab("events");
    setHighlight(i);
    requestAnimationFrame(() => document.getElementById(`log-${i}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };

  if (!valid) {
    return (
      <>
        <PageHeader eyebrow="Transaction investigation" title="Invalid transaction hash" />
        <ErrorState title="Invalid input" message="A transaction hash is 0x followed by 64 hexadecimal characters." />
      </>
    );
  }

  const n = NETWORKS[network];
  return (
    <>
      <PageHeader
        eyebrow="Transaction investigation"
        title={
          <span className="flex flex-wrap items-center gap-3">
            Transaction {r && <StatusBadge status={r.status} />}
          </span>
        }
        description={
          <span className="flex min-w-0 items-center gap-1">
            <Mono className="min-w-0 break-all text-ink-2">{hash}</Mono>
            <CopyButton value={hash} label="Copy transaction hash" />
            <ExternalLink href={explorerLink(network, "tx", hash)} className="size-7 justify-center" />
          </span>
        }
        actions={
          r && (
            <>
              <CopyLinkButton />
              <Menu
                label="Export"
                icon={<Download className="size-3.5" strokeWidth={1.75} />}
                items={[
                  {
                    label: "Markdown report",
                    hint: "Report with finality and related transactions",
                    onSelect: () => exportWith((x) => download(`solace-tx-${hash.slice(0, 12)}.md`, txReportMarkdown(r, saved?.note, x), "text/markdown")),
                  },
                  {
                    label: "JSON investigation",
                    hint: "Reconstruction, finality and related data",
                    onSelect: () => exportWith((x) => download(`solace-tx-${hash.slice(0, 12)}.json`, JSON.stringify(txExportJson(r, x, saved?.note), null, 2), "application/json")),
                  },
                ]}
              />
              <SaveInvestigation kind="tx" refId={hash} network={network} defaultTitle={r.interpretations[0]?.summary ?? `Transaction ${hash.slice(0, 10)}`} summary={r.interpretations[0]?.summary ?? ""} />
            </>
          )
        }
      />

      {exporting && (
        <p role="status" aria-live="polite" className="mb-4 rounded-lg border border-line bg-surface px-4 py-2 text-[13px] text-ink-2" data-testid="export-status">
          {exporting}
        </p>
      )}
      {error && <ErrorState title={error.code === "NOT_FOUND" ? "Transaction not found" : "Reconstruction failed"} message={error.message} code={error.code} onRetry={error.code === "NOT_FOUND" ? undefined : reload} />}

      {loading && !r && <TxSkeleton />}

      {r && <TxProvenanceBar r={r} network={network} />}

      {r && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-5">
            {saved?.note && (
              <Panel title="Analyst note" description={`Saved ${new Date(saved.updatedAt).toLocaleString()}`}>
                <p className="whitespace-pre-wrap text-sm text-ink-2">{saved.note}</p>
              </Panel>
            )}
            <Panel title="What happened" description="Inferred interpretations built from the transaction's on-chain receipt and logs. Each shows its evidence and confidence; it is not itself on-chain data.">
              <Interpretations items={r.interpretations} network={network} r={r} onEvidence={jumpToLog} />
            </Panel>

            <Panel bodyClassName="pt-0">
              <Tabs
                value={tab}
                onChange={setTab}
                tabs={[
                  { id: "timeline", label: "Execution timeline", count: r.steps.length },
                  { id: "flow", label: "Asset flow", count: r.transfers.length },
                  { id: "entities", label: "Entities", count: r.entities.length },
                  { id: "events", label: "Events", count: r.logs.length },
                  { id: "call", label: "Call data" },
                  { id: "related", label: "Related" },
                ]}
                className="mb-5"
              />
              {tab === "timeline" && (
                <TabPanel id="timeline">
                  <Timeline r={r} network={network} onEvidence={jumpToLog} />
                </TabPanel>
              )}
              {tab === "flow" && (
                <TabPanel id="flow">
                  <AssetFlow r={r} network={network} onEvidence={jumpToLog} />
                </TabPanel>
              )}
              {tab === "entities" && (
                <TabPanel id="entities">
                  <Entities r={r} network={network} />
                </TabPanel>
              )}
              {tab === "events" && (
                <TabPanel id="events">
                  <Events r={r} network={network} highlight={highlight} />
                </TabPanel>
              )}
              {tab === "related" && (
                <TabPanel id="related">
                  <RelatedTransactions hash={hash} network={network} tokens={r.tokens} onEvidence={jumpToLog} />
                </TabPanel>
              )}
              {tab === "call" && (
                <TabPanel id="call">
                  <CallData r={r} network={network} />
                </TabPanel>
              )}
            </Panel>
          </div>

          <aside className="min-w-0 space-y-5">
            <Panel title="Transaction facts" actions={<ProvenanceBadge value="verified" />}>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-4 xl:grid-cols-1">
                <KV label="Block">
                  <Link href={hrefBlock(r.block.number, network)} className="tabular text-accent-text hover:underline">
                    {r.block.number.toLocaleString("en-US")}
                  </Link>
                  <span className="ml-1 text-[12px] text-ink-3">pos {r.position}</span>
                </KV>
                <KV label="Time">
                  <TimeAgo ts={r.block.timestamp} />
                  <div className="text-[12px] text-ink-3">{formatUtc(r.block.timestamp)}</div>
                </KV>
                <KV label="From" className="col-span-2 xl:col-span-1">
                  <AddressLink address={r.from} network={network} kind={r.entities.find((e) => e.address === r.from)?.kind} />
                </KV>
                <KV label={r.contractCreated ? "Created contract" : "To"} className="col-span-2 xl:col-span-1">
                  {r.to || r.contractCreated ? (
                    <AddressLink address={(r.to ?? r.contractCreated)!} network={network} token={r.tokens[(r.to ?? r.contractCreated)!]} kind={r.entities.find((e) => e.address === (r.to ?? r.contractCreated))?.kind} />
                  ) : (
                    "None"
                  )}
                </KV>
                <KV label="Value">
                  <TokenAmount amount={r.value} token={null} tokens={r.tokens} nativeSymbol={n.nativeSymbol} />
                </KV>
                <KV label="Nonce">
                  <span className="tabular">{r.nonce}</span>
                </KV>
                <KV label="Fee">
                  <span className="tabular" title={`${r.fee.feeWei} wei`}>
                    {formatAmount(r.fee.feeWei, 18, 9)} {n.nativeSymbol}
                  </span>
                  <span className="ml-1 align-middle">
                    <ProvenanceBadge value="derived" compact />
                  </span>
                </KV>
                <KV label="Gas used / limit">
                  <span className="tabular">
                    {Number(r.fee.gasUsed).toLocaleString("en-US")} / {Number(r.fee.gasLimit).toLocaleString("en-US")}
                  </span>
                </KV>
                <KV label="Effective gas price">
                  <span className="tabular">{formatAmount(r.fee.effectiveGasPrice, 9, 4)} gwei</span>
                </KV>
                <KV label="Type">
                  <span className="tabular">{r.type}</span>
                </KV>
              </dl>
            </Panel>

            <FinalityPanel block={r.block.number} network={network} />

            <Panel title="Limitations" description="What this reconstruction cannot see.">
              <ul className="list-disc space-y-2 pl-4 text-[13px] text-ink-2">
                {r.limitations.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </Panel>

            <Panel title="Data source">
              <dl className="space-y-3 text-[13px]">
                <KV label="RPC">
                  <Mono>{r.source.rpcHost}</Mono>
                  <span className="block text-[12px] text-ink-3">{rpcSourceLabel(network, r.source.rpcHost).label}</span>
                </KV>
                <KV label="Chain ID">
                  {r.chainId} ({n.name})
                </KV>
                <KV label="Fetched">{new Date(r.source.fetchedAt).toLocaleString()}</KV>
                <KV label="Internal ETH">
                  {r.sources?.internalTransfers.status === "included" ? (
                    <span data-testid="internal-source">
                      Alchemy Transfers API: {r.sources.internalTransfers.count} movement{r.sources.internalTransfers.count === 1 ? "" : "s"}
                      <span className="block text-[12px] text-ink-3">
                        {r.sources.internalTransfers.confirmed} confirmed by archive balances, {r.sources.internalTransfers.count - r.sources.internalTransfers.confirmed} indexed only
                      </span>
                    </span>
                  ) : (
                    <span data-testid="internal-source">
                      Not available
                      <span className="block text-[12px] text-ink-3">{r.sources?.internalTransfers.detail ?? "No indexed-data provider was used."}</span>
                    </span>
                  )}
                </KV>
                {r.tokenRegistry && (
                  <KV label="Official token list">
                    {r.tokenRegistry.source === "snapshot" ? `Registry snapshot (${r.tokenRegistry.snapshotDate}), live registry unavailable` : "Robinhood docs + asset registry (live)"}
                    <span className="block text-[12px] text-ink-3">{r.tokenRegistry.officialCount} official tokens</span>
                  </KV>
                )}
              </dl>
            </Panel>
          </aside>
        </div>
      )}
    </>
  );
}

function CopyLinkButton() {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(window.location.href);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch {
          window.prompt("Copy link:", window.location.href);
        }
      }}
    >
      <Link2 className="size-3.5" strokeWidth={1.75} />
      {done ? "Link copied" : "Copy link"}
    </Button>
  );
}

function TxSkeleton() {
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]" aria-busy>
      <div className="space-y-5">
        <Panel title="What happened">
          <p className="mb-4 text-[13px] text-ink-3">Fetching the transaction, receipt and related contracts from Robinhood Chain…</p>
          <LoadingBlock rows={3} label="Reconstructing transaction" />
        </Panel>
        <Panel>
          <Skeleton className="mb-5 h-8 w-2/3" />
          <LoadingBlock rows={8} />
        </Panel>
      </div>
      <Panel title="Transaction facts">
        <LoadingBlock rows={10} />
      </Panel>
    </div>
  );
}
