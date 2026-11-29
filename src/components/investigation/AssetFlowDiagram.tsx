"use client";
import { useMemo, useState } from "react";
import { ArrowRight, Info, Repeat, X } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import type { TxReconstruction } from "@/lib/reconstruct/types";
import { buildFlow, flowAmountText, provenanceText, type FlowRow, type Lane, type LaneRole } from "@/lib/flow/model";
import { formatAmount, shortHex } from "@/lib/format/units";
import { AddressLink, ConfidenceBadge, KIND_LABEL, Mono, ProvenanceBadge, TokenAmount } from "@/components/ui/data";
import { TokenBadge } from "@/components/ui/TokenBadge";
import { Badge, Button, cx } from "@/components/ui/primitives";

/** Restrained, distinguishable asset colours (all >= 4.5:1 on white for labels). */
const PALETTE = ["#1a7340", "#8a5a00", "#2f6b70", "#4c5560", "#9a3b52", "#5e5a1f", "#3f5f8a", "#7a4b2a"];
const ROLE_LABEL: Record<LaneRole, string> = {
  sender: "Sender",
  called: "Called contract",
  created: "Created contract",
  pool: "Pool",
  "pool-manager": "Pool manager",
  token: "Token contract",
  recipient: "Recipient",
  other: "Participant",
  mint: "Mint",
  burn: "Burn",
  fee: "Network fee",
};
const KIND_TEXT: Record<FlowRow["kind"], string> = {
  native: "Native value",
  internal: "Internal ETH",
  transfer: "Transfer",
  mint: "Mint",
  burn: "Burn",
  "swap-in": "Swap input",
  "swap-out": "Swap output",
  fee: "Network fee",
};

const ROW_H = 46;
const HEAD_H = 58;
const MAX_ROWS = 40;

type Selection = { type: "row"; id: string } | { type: "lane"; id: string } | null;

export function AssetFlowDiagram({ r, network, onEvidence }: { r: TxReconstruction; network: NetworkId; onEvidence: (logIndex: number) => void }) {
  const flow = useMemo(() => buildFlow(r), [r]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [showFee, setShowFee] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [sel, setSel] = useState<Selection>(null);

  const color = (asset: string) => (asset === "native" ? "#121513" : PALETTE[flow.assets.indexOf(asset) % PALETTE.length]);
  const symbol = (asset: string) => (asset === "native" ? "ETH" : (r.tokens[asset]?.symbol ?? shortHex(asset, 6, 4)));
  const amountText = (row: FlowRow) => flowAmountText(row, r.tokens);
  // What the evidence behind the drawn movements actually is (not a blanket "verified").
  const hasIndexed = flow.rows.some((x) => x.provenance === "indexed");
  const hasConfirmedInternal = flow.rows.some((x) => x.internal && x.provenance === "verified");
  const hasFee = showFee && flow.rows.some((x) => x.kind === "fee");
  const hasInternal = flow.rows.some((x) => x.internal);

  const visibleRows = flow.rows.filter((x) => (x.kind === "fee" ? showFee : !hidden.has(x.asset)));
  const rows = showAll ? visibleRows : visibleRows.slice(0, MAX_ROWS);
  const usedLanes = new Set(rows.flatMap((x) => [x.from, x.to]));
  const lanes = flow.lanes.filter((l) => usedLanes.has(l.id) || flow.swaps.some((s) => s.lane === l.id && rows.some((x) => x.swapId === s.id)));
  // Narrower lanes when there are many participants, so typical routes fit without scrolling.
  const LANE_W = lanes.length > 6 ? 122 : 148;
  const maxLabel = lanes.length > 6 ? 16 : 20;
  const laneX = (id: string) => lanes.findIndex((l) => l.id === id) * LANE_W + LANE_W / 2;
  const width = Math.max(lanes.length * LANE_W, 320);
  const height = HEAD_H + rows.length * ROW_H + 16;

  const selRow = sel?.type === "row" ? flow.rows.find((x) => x.id === sel.id) : null;
  const selLane = sel?.type === "lane" ? flow.lanes.find((l) => l.id === sel.id) : null;
  const related = (row: FlowRow) => !sel || (sel.type === "row" ? sel.id === row.id || (selRow?.swapId && selRow.swapId === row.swapId) : row.from === sel.id || row.to === sel.id);

  const laneTitle = (l: Lane) =>
    l.address
      ? r.tokens[l.address]?.symbol
        ? `${r.tokens[l.address]!.symbol} token`
        : l.role === "called" && l.kind === "delegated"
          ? "Called wallet (EIP-7702)"
          : ROLE_LABEL[l.role]
      : ROLE_LABEL[l.role];

  if (!flow.rows.length) return null;

  return (
    <section aria-labelledby="flow-diagram-title" data-testid="flow-diagram">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 id="flow-diagram-title" className="flex items-center gap-2 text-sm font-semibold text-ink">
          Flow diagram
        </h3>
        <span className="flex flex-wrap items-center gap-1.5" data-testid="flow-provenance">
          <ProvenanceBadge value="verified" />
          {hasIndexed && <ProvenanceBadge value="indexed" />}
          {hasFee && <ProvenanceBadge value="derived" />}
        </span>
        <span className="text-[12px] text-ink-3">
          {hasInternal
            ? "Event-log movements in execution order, then internal ETH (its position relative to events is not observable)."
            : "Movements in execution order."}{" "}
          Select an arrow or participant to inspect it.
        </span>
      </div>
      <p className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3" data-testid="flow-legend">
        <span>
          <span aria-hidden className="mr-1 inline-block w-5 border-t-2 border-ink-2 align-middle" />
          Solid: verified event log or transaction value{hasConfirmedInternal ? ", or internal ETH confirmed by balances" : ""}
        </span>
        {hasIndexed && (
          <span>
            <span aria-hidden className="mr-1 inline-block w-5 border-t-2 border-dotted border-ink-2 align-middle" />
            Dotted: internal ETH indexed by Alchemy, not independently confirmed
          </span>
        )}
        <span>
          <span aria-hidden className="mr-1 inline-block w-5 border-t-2 border-dashed border-ink-2 align-middle" />
          Dashed: mint, burn{hasFee ? ", or the network fee (derived from the receipt)" : ""}
        </span>
      </p>

      {/* Asset legend doubles as a filter */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Assets shown">
        {flow.assets.map((a) => {
          const on = !hidden.has(a);
          return (
            <button
              key={a}
              aria-pressed={on}
              onClick={() =>
                setHidden((h) => {
                  const n = new Set(h);
                  if (n.has(a)) n.delete(a);
                  else n.add(a);
                  return n;
                })
              }
              className={cx("inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px]", on ? "border-line-strong bg-surface text-ink" : "border-line text-ink-3 line-through")}
            >
              <span className="size-2.5 rounded-full" style={{ background: on ? color(a) : "var(--border-strong)" }} aria-hidden />
              {symbol(a)}
              {a !== "native" && <TokenBadge token={r.tokens[a]} />}
            </button>
          );
        })}
        <button
          aria-pressed={showFee}
          onClick={() => setShowFee((v) => !v)}
          className={cx("inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed px-2.5 text-[12px]", showFee ? "border-line-strong text-ink" : "border-line text-ink-3 line-through")}
        >
          Network fee
        </button>
      </div>

      {/* Desktop: sequence-lane diagram */}
      <div className="hidden overflow-x-auto rounded-lg border border-line bg-surface md:block">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`Asset flow: ${rows.length} movements between ${lanes.length} participants`}
          className="block"
        >
          <defs>
            {[...new Set([...flow.assets, "native", "fee"])].map((a) => (
              <marker key={a} id={`arrow-${a}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill={a === "fee" ? "var(--text-3)" : color(a)} />
              </marker>
            ))}
          </defs>
          {lanes.map((l, i) => {
            const x = i * LANE_W + LANE_W / 2;
            const active = sel?.type === "lane" && sel.id === l.id;
            const pseudo = !l.address;
            return (
              <g key={l.id}>
                <line x1={x} x2={x} y1={HEAD_H - 6} y2={height - 8} stroke="var(--border)" strokeDasharray={pseudo ? "3 4" : "0"} />
                <g
                  role="button"
                  tabIndex={0}
                  aria-label={`${laneTitle(l)} ${l.address ?? ""}`}
                  aria-pressed={active}
                  onClick={() => setSel(active ? null : { type: "lane", id: l.id })}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setSel(active ? null : { type: "lane", id: l.id }))}
                  className="cursor-pointer focus:outline-none"
                >
                  <rect x={x - LANE_W / 2 + 6} y={6} width={LANE_W - 12} height={HEAD_H - 16} rx={6} fill={active ? "var(--accent-soft)" : "var(--surface-2)"} stroke={active ? "var(--accent)" : "transparent"} />
                  <text x={x} y={24} textAnchor="middle" fontSize="11.5" fontWeight={600} fill="var(--text)">
                    {laneTitle(l).slice(0, maxLabel)}
                  </text>
                  <text x={x} y={39} textAnchor="middle" fontSize="10.5" fontFamily="var(--font-mono)" fill="var(--text-3)">
                    {l.address ? shortHex(l.address, 6, 4) : l.role === "fee" ? "derived" : "zero address"}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Swap brackets on pool lanes */}
          {flow.swaps.map((s) => {
            const idxs = rows.map((x, i) => (x.swapId === s.id ? i : -1)).filter((i) => i >= 0);
            if (!idxs.length || !lanes.some((l) => l.id === s.lane)) return null;
            const x = laneX(s.lane);
            const y1 = HEAD_H + Math.min(...idxs) * ROW_H + 10;
            const y2 = HEAD_H + Math.max(...idxs) * ROW_H + ROW_H - 10;
            return (
              <g key={s.id} aria-hidden>
                <rect x={x - 9} y={y1} width={18} height={y2 - y1} rx={9} fill="var(--warn-soft)" stroke="var(--warn)" strokeOpacity={0.35} />
                <text x={x} y={(y1 + y2) / 2 + 4} textAnchor="middle" fontSize="11" fill="var(--warn)">⇄</text>
              </g>
            );
          })}

          {rows.map((row, i) => {
            const y = HEAD_H + i * ROW_H + ROW_H / 2 + 6;
            const x1 = laneX(row.from);
            const x2 = laneX(row.to);
            const dir = x2 >= x1 ? 1 : -1;
            const fee = row.kind === "fee";
            const c = fee ? "var(--text-3)" : color(row.asset);
            const active = sel?.type === "row" && sel.id === row.id;
            const dim = !related(row);
            const endpoint = (id: string) => {
              const l = flow.lanes.find((x) => x.id === id);
              return l?.address ? `${laneTitle(l)} ${l.address}` : l ? laneTitle(l) : id;
            };
            const label = `${KIND_TEXT[row.kind]}: ${amountText(row)} from ${endpoint(row.from)} to ${endpoint(row.to)}, ${provenanceText(row)}`;
            return (
              <g
                key={row.id}
                role="button"
                tabIndex={0}
                aria-label={label}
                aria-pressed={active}
                data-row-kind={row.kind}
                onClick={() => setSel(active ? null : { type: "row", id: row.id })}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setSel(active ? null : { type: "row", id: row.id }))}
                opacity={dim ? 0.25 : 1}
                className="cursor-pointer focus:outline-none"
              >
                <rect x={Math.min(x1, x2) - 8} y={y - 22} width={Math.abs(x2 - x1) + 16} height={30} fill={active ? "var(--accent-soft)" : "transparent"} rx={4} />
                {x1 === x2 ? (
                  <path d={`M${x1} ${y - 6} c 36 -10 36 18 0 12`} fill="none" stroke={c} strokeWidth={1.75} markerEnd={`url(#arrow-${fee ? "fee" : row.asset})`} />
                ) : (
                  <line
                    x1={x1 + dir * 4}
                    x2={x2 - dir * 6}
                    y1={y}
                    y2={y}
                    stroke={c}
                    strokeWidth={active ? 2.5 : 1.75}
                    strokeDasharray={fee || row.kind === "mint" || row.kind === "burn" ? "5 4" : row.provenance === "derived" || row.provenance === "indexed" ? "2 3" : "0"}
                    markerEnd={`url(#arrow-${fee ? "fee" : row.asset})`}
                  />
                )}
                <text x={(x1 + x2) / 2 + (x1 === x2 ? 40 : 0)} y={y - 7} textAnchor="middle" fontSize="11.5" fill={c} fontWeight={500}>
                  {amountText(row)}
                  {row.kind === "swap-in" || row.kind === "swap-out" ? "  ⇄" : ""}
                  {row.internal ? (row.provenance === "indexed" ? "  · internal (Alchemy)" : "  · internal ✓") : ""}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Mobile: the same movements as an ordered step list */}
      <ol className="space-y-2 md:hidden" aria-label="Asset movements in execution order">
        {rows.map((row) => {
          const active = sel?.type === "row" && sel.id === row.id;
          const fl = flow.lanes.find((l) => l.id === row.from)!;
          const tl = flow.lanes.find((l) => l.id === row.to)!;
          return (
            <li key={row.id}>
              <button
                onClick={() => setSel(active ? null : { type: "row", id: row.id })}
                aria-pressed={active}
                data-row-kind={row.kind}
                className={cx("w-full rounded-lg border p-3 text-left", active ? "border-accent bg-accent-soft/50" : "border-line")}
                style={{ borderLeft: `3px ${row.kind === "fee" ? "dashed" : "solid"} ${row.kind === "fee" ? "var(--text-3)" : color(row.asset)}` }}
              >
                <span className="flex items-center justify-between gap-2 text-[12px] text-ink-3">
                  <span>
                    {KIND_TEXT[row.kind]}
                    {row.logIndex !== null && ` · log ${row.logIndex}`}
                    {row.internal && ` · internal ETH, ${row.provenance === "verified" ? "confirmed" : "Alchemy-indexed"}`}
                  </span>
                  {(row.kind === "swap-in" || row.kind === "swap-out") && <Repeat className="size-3.5 text-warn" strokeWidth={1.75} aria-label="Swap leg" />}
                </span>
                <span className="mt-1 block text-sm font-medium" style={{ color: row.kind === "fee" ? undefined : color(row.asset) }}>
                  {amountText(row)}
                </span>
                <span className="sr-only">, {provenanceText(row)}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1 text-[12px] text-ink-2">
                  {laneTitle(fl)} <Mono className="text-ink-3">{fl.address ? shortHex(fl.address, 6, 4) : ""}</Mono>
                  <ArrowRight className="size-3 text-ink-3" strokeWidth={1.75} aria-label="to" />
                  {laneTitle(tl)} <Mono className="text-ink-3">{tl.address ? shortHex(tl.address, 6, 4) : ""}</Mono>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {visibleRows.length > MAX_ROWS && (
        <div className="mt-3 text-center">
          <Button size="sm" onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Show first ${MAX_ROWS} movements` : `Show all ${visibleRows.length} movements`}
          </Button>
        </div>
      )}

      {/* Inspector */}
      {(selRow || selLane) && (
        <div className="animate-in mt-3 rounded-lg border border-line bg-surface-2 p-3 text-[13px]" data-testid="flow-inspector" aria-live="polite">
          <div className="mb-2 flex items-start justify-between gap-2">
            <p className="font-semibold text-ink">{selRow ? KIND_TEXT[selRow.kind] : laneTitle(selLane!)}</p>
            <button onClick={() => setSel(null)} aria-label="Close details" className="rounded p-1 text-ink-3 hover:bg-surface hover:text-ink">
              <X className="size-4" strokeWidth={1.75} />
            </button>
          </div>
          {selRow && <RowDetails row={selRow} r={r} network={network} flowSwaps={flow.swaps} onEvidence={onEvidence} />}
          {selLane && <LaneDetails lane={selLane} r={r} network={network} rows={flow.rows} symbol={symbol} />}
        </div>
      )}

      {flow.notes.length > 0 && (
        <ul className="mt-3 space-y-1 text-[12px] text-ink-3">
          {flow.notes.map((n) => (
            <li key={n} className="flex gap-1.5">
              <Info className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              {n}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RowDetails({ row, r, network, flowSwaps, onEvidence }: { row: FlowRow; r: TxReconstruction; network: NetworkId; flowSwaps: ReturnType<typeof buildFlow>["swaps"]; onEvidence: (i: number) => void }) {
  const swap = row.swapId ? flowSwaps.find((s) => s.id === row.swapId) : null;
  const ep = (id: string) =>
    id === "mint" ? <span className="text-ink-2">Zero address (mint)</span> : id === "burn" ? <span className="text-ink-2">Zero address (burn)</span> : id === "fee" ? <span className="text-ink-2">Network fee</span> : <AddressLink address={id} network={network} token={r.tokens[id]} kind={r.entities.find((e) => e.address === id)?.kind} />;
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[140px_1fr]">
      <dt className="text-ink-3">From</dt>
      <dd>{ep(row.from)}</dd>
      <dt className="text-ink-3">To</dt>
      <dd>{ep(row.to)}</dd>
      <dt className="text-ink-3">Amount</dt>
      <dd>
        {row.assetKind === "erc1155" ? (
          <span>
            {row.amount} × token id #{row.tokenId} (ERC-1155)
          </span>
        ) : row.tokenId ? (
          <span>NFT #{row.tokenId}</span>
        ) : (
          <TokenAmount amount={row.amount} token={row.token} tokens={r.tokens} />
        )}
        <span className="ml-2 font-mono text-[11px] text-ink-3">{row.amount} raw</span>
        {row.scaled && <span className="block text-[12px] text-ink-3">{formatAmount(row.scaled, row.token ? (r.tokens[row.token]?.decimals ?? null) : 18)} shares (ERC-8056 scaled UI)</span>}
      </dd>
      <dt className="text-ink-3">Source</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <ProvenanceBadge value={row.provenance} />
        {row.logIndex !== null ? (
          <button onClick={() => onEvidence(row.logIndex!)} className="font-mono text-[12px] text-accent-text hover:underline">
            Transfer event, log {row.logIndex}
          </button>
        ) : row.internal ? (
          <span className="text-ink-2" data-testid="internal-attribution">
            Internal ETH transfer reported by Alchemy&apos;s Transfers API{row.internal.traceAddress ? ` (call-tree position ${row.internal.traceAddress})` : ""}.{" "}
            {row.internal.crossCheck === "confirmed"
              ? "Confirmed: archive balance changes of both endpoints match every ETH movement in the block."
              : row.internal.crossCheck === "inconclusive"
                ? "Not confirmed: balance changes could not be matched, for example because of other activity in the same block."
                : "Not cross-checked."}
          </span>
        ) : row.kind === "native" ? (
          <span className="text-ink-2">Top-level transaction value</span>
        ) : (
          <span className="text-ink-2">
            gasUsed {Number(r.fee.gasUsed).toLocaleString("en-US")} × effective gas price {formatAmount(r.fee.effectiveGasPrice, 9, 4)} gwei
          </span>
        )}
      </dd>
      {swap && (
        <>
          <dt className="text-ink-3">Swap</dt>
          <dd className="space-y-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge>{swap.protocol.replace("uniswap-", "").toUpperCase()}-style</Badge>
              <ConfidenceBadge value={swap.confidence} />
              <button onClick={() => onEvidence(swap.logIndex)} className="font-mono text-[12px] text-accent-text hover:underline">
                Swap event, log {swap.logIndex}
              </button>
            </span>
            <span className="block text-ink-2">{swap.rationale}</span>
          </dd>
        </>
      )}
    </dl>
  );
}

function LaneDetails({ lane, r, network, rows, symbol }: { lane: Lane; r: TxReconstruction; network: NetworkId; rows: FlowRow[]; symbol: (a: string) => string }) {
  const entity = lane.address ? r.entities.find((e) => e.address === lane.address) : null;
  const ins = rows.filter((x) => x.to === lane.id).length;
  const outs = rows.filter((x) => x.from === lane.id).length;
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[140px_1fr]">
      {lane.address && (
        <>
          <dt className="text-ink-3">Address</dt>
          <dd>
            <AddressLink address={lane.address} network={network} token={r.tokens[lane.address]} kind={entity?.kind} full />
          </dd>
          <dt className="text-ink-3">Account type</dt>
          <dd className="text-ink-2">{entity ? KIND_LABEL[entity.kind] : "Unknown"}</dd>
        </>
      )}
      {entity && entity.roles.length > 0 && (
        <>
          <dt className="text-ink-3">Roles</dt>
          <dd className="flex flex-wrap gap-1">
            {entity.roles.map((x) => (
              <Badge key={x}>{x}</Badge>
            ))}
          </dd>
        </>
      )}
      <dt className="text-ink-3">Movements</dt>
      <dd className="text-ink-2">
        {ins} in, {outs} out
      </dd>
      {Object.keys(lane.net).length > 0 && (
        <>
          <dt className="flex items-center gap-1.5 text-ink-3">
            Net change <ProvenanceBadge value="derived" compact />
          </dt>
          <dd className="space-y-0.5">
            {Object.entries(lane.net).map(([asset, d]) => (
              <span key={asset} className="block">
                <TokenAmount amount={d} token={asset === "native" ? null : (asset as `0x${string}`)} tokens={r.tokens} signed />
                <span className="sr-only">{symbol(asset)}</span>
              </span>
            ))}
            <span className="block text-[12px] text-ink-3" data-testid="lane-net-scope">
              Sum of the movements drawn{rows.some((x) => x.tokenId && (x.from === lane.id || x.to === lane.id)) ? " for fungible assets (NFT and ERC-1155 movements are listed, not netted)" : ""}, excluding the network fee.
            </span>
          </dd>
        </>
      )}
      {lane.address === r.from && BigInt(r.fee.feeWei) > 0n && (
        <>
          <dt className="text-ink-3">Network fee</dt>
          <dd className="text-ink-2" data-testid="lane-fee">
            <TokenAmount amount={r.fee.feeWei} token={null} tokens={r.tokens} /> paid separately by the sender (derived from the receipt).
          </dd>
        </>
      )}
      {lane.role === "fee" && (
        <>
          <dt className="text-ink-3">Note</dt>
          <dd className="text-ink-2">Derived from the receipt (gas used × effective gas price). The fee recipient is not an address in the logs.</dd>
        </>
      )}
    </dl>
  );
}
