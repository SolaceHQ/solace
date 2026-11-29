"use client";
import { useMemo, useState } from "react";
import { ArrowRight, ArrowRightLeft, CheckCircle2, ChevronDown, ChevronRight, Coins, FileCode2, Flag, Fuel, Play, Radio, Repeat, Search, XCircle } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import type { ExecutionStep, Interpretation, TxReconstruction } from "@/lib/reconstruct/types";
import { AddressLink, ConfidenceBadge, KIND_LABEL, Mono, ProvenanceBadge, TokenAmount } from "@/components/ui/data";
import { Badge, Button, EmptyState, cx } from "@/components/ui/primitives";
import { formatAmount } from "@/lib/format/units";
import { RichText } from "./RichText";
import { groupSteps } from "@/lib/reconstruct/steps";
import { AssetFlowDiagram } from "./AssetFlowDiagram";

const STEP_ICON: Record<ExecutionStep["kind"], typeof Play> = {
  origin: Play,
  call: FileCode2,
  event: Radio,
  transfer: Coins,
  swap: Repeat,
  outcome: Flag,
  fee: Fuel,
};

export function Interpretations({ items, network, r, onEvidence }: { items: Interpretation[]; network: NetworkId; r: TxReconstruction; onEvidence: (logIndex: number) => void }) {
  const [open, setOpen] = useState<string | null>(items[0]?.id ?? null);
  return (
    <ul className="divide-y divide-line">
      {items.map((i) => {
        const expanded = open === i.id;
        return (
          <li key={i.id} className="py-3 first:pt-0 last:pb-0">
            <button className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(expanded ? null : i.id)} aria-expanded={expanded}>
              <span className="mt-0.5 text-ink-3">{expanded ? <ChevronDown className="size-4" strokeWidth={1.75} /> : <ChevronRight className="size-4" strokeWidth={1.75} />}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium leading-snug text-ink">{i.summary}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <ProvenanceBadge value="inferred" />
                  <ConfidenceBadge value={i.confidence} />
                  <span className="text-[12px] text-ink-3">{i.type.replace(/-/g, " ")}</span>
                </span>
              </span>
            </button>
            {expanded && (
              <div className="animate-in ml-7 mt-3 space-y-3 rounded-lg bg-surface-2 p-3 text-[13px]">
                <p className="text-ink-2">
                  <span className="font-medium text-ink">Rationale. </span>
                  <RichText text={i.rationale} network={network} tokens={r.tokens} />
                </p>
                {i.evidence.length > 0 && (
                  <div>
                    <p className="font-medium text-ink">Evidence</p>
                    <ul className="mt-1.5 space-y-1">
                      {i.evidence.map((e, k) => {
                        const m = e.ref.match(/^log:(\d+)$/);
                        return (
                          <li key={k} className="flex flex-wrap items-center gap-2">
                            {m ? (
                              <button onClick={() => onEvidence(Number(m[1]))} className="rounded bg-surface px-1.5 font-mono text-[12px] text-accent-text hover:underline">
                                log {m[1]}
                              </button>
                            ) : (
                              <Mono className="rounded bg-surface px-1.5 text-ink-2">{e.ref.length > 48 ? `${e.ref.slice(0, 46)}…` : e.ref}</Mono>
                            )}
                            <span className="min-w-0 break-words text-ink-2"><RichText text={e.note} network={network} tokens={r.tokens} /></span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type StepFilter = "all" | "assets" | "events";

function StepRow({ s, r, network, onEvidence, last, group, expanded, onToggle }: { s: ExecutionStep; r: TxReconstruction; network: NetworkId; onEvidence: (i: number) => void; last: boolean; group?: { period: number; repeats: number; total: number }; expanded?: boolean; onToggle?: () => void }) {
  const groupCount = group?.repeats;
  const Icon = s.kind === "outcome" ? (r.status === "success" ? CheckCircle2 : XCircle) : STEP_ICON[s.kind];
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span className="absolute left-[15px] top-8 bottom-0 w-px bg-line" aria-hidden />}
      <span
        className={cx(
          "relative z-[1] flex size-8 shrink-0 items-center justify-center rounded-full border",
          s.kind === "outcome" && r.status === "reverted" ? "border-danger/30 bg-danger-soft text-danger" : s.provenance === "inferred" ? "border-warn/25 bg-warn-soft text-warn" : "border-line bg-surface text-ink-2",
        )}
      >
        <Icon className="size-4" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium text-ink">{s.title}</span>
          {groupCount && <Badge>×{groupCount}</Badge>}
          <ProvenanceBadge value={s.provenance} />
          {s.confidence && <ConfidenceBadge value={s.confidence} />}
          {s.logIndex !== null && (
            <button onClick={() => onEvidence(s.logIndex!)} className="font-mono text-[11px] text-ink-3 hover:text-accent-text">
              log {s.logIndex}
            </button>
          )}
        </div>
        <p className="mt-1 break-words text-[13px] leading-relaxed text-ink-2">
          {group
            ? group.period === 1
              ? `${group.repeats} consecutive similar steps. First: `
              : `A ${group.period}-step pattern repeats ${group.repeats} times (${group.total} steps). Pattern starts with: `
            : null}
          <RichText text={s.detail} network={network} tokens={r.tokens} />
        </p>
        {s.address && s.kind !== "origin" && s.kind !== "fee" && (
          <p className="mt-1 flex items-center gap-1 text-[12px] text-ink-3">
            {s.kind === "call" ? "Target" : "Emitted by"} <AddressLink address={s.address} network={network} token={r.tokens[s.address]} copy={false} />
          </p>
        )}
        {groupCount && (
          <button onClick={onToggle} aria-expanded={expanded} className="mt-1.5 text-[12px] font-medium text-accent-text hover:underline">
            {expanded ? "Collapse" : `Show all ${group!.total}`}
          </button>
        )}
      </div>
    </li>
  );
}

export function Timeline({ r, network, onEvidence }: { r: TxReconstruction; network: NetworkId; onEvidence: (i: number) => void }) {
  const [filter, setFilter] = useState<StepFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const steps = r.steps.filter((s) =>
    filter === "all" ? true : filter === "assets" ? s.kind === "transfer" || s.kind === "swap" : s.kind === "event",
  );
  const groups = useMemo(() => groupSteps(steps), [steps]);
  const LIMIT = 40;
  const visible = showAll ? groups : groups.slice(0, LIMIT);
  const toggle = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(
          [
            ["all", `All steps (${r.steps.length})`],
            ["assets", "Transfers & swaps"],
            ["events", "Other events"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setFilter(id)}
            aria-pressed={filter === id}
            className={cx("h-8 rounded-full border px-3 text-[13px]", filter === id ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto text-[12px] text-ink-3">Ordered by event log index (emission order). Repeated steps are grouped.</span>
      </div>
      {visible.length === 0 ? (
        <EmptyState title="No steps match this filter" />
      ) : (
        <ol className="relative" data-testid="timeline">
          {visible.map((g, gi) => {
            const lastGroup = gi === visible.length - 1;
            if (g.steps.length === 1) return <StepRow key={g.key} s={g.steps[0]} r={r} network={network} onEvidence={onEvidence} last={lastGroup} />;
            const expanded = open.has(g.key);
            return expanded ? (
              g.steps.map((s, si) => (
                <StepRow
                  key={`${g.key}:${s.seq}`}
                  s={s}
                  r={r}
                  network={network}
                  onEvidence={onEvidence}
                  last={lastGroup && si === g.steps.length - 1}
                  group={si === 0 ? { period: g.period, repeats: g.repeats, total: g.steps.length } : undefined}
                  expanded
                  onToggle={() => toggle(g.key)}
                />
              ))
            ) : (
              <StepRow key={g.key} s={g.steps[0]} r={r} network={network} onEvidence={onEvidence} last={lastGroup} group={{ period: g.period, repeats: g.repeats, total: g.steps.length }} expanded={false} onToggle={() => toggle(g.key)} />
            );
          })}
        </ol>
      )}
      {groups.length > LIMIT && (
        <div className="mt-4 text-center">
          <Button size="sm" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show fewer steps" : `Show all ${groups.length} entries`}
          </Button>
        </div>
      )}
    </div>
  );
}

export function AssetFlow({ r, network, onEvidence }: { r: TxReconstruction; network: NetworkId; onEvidence: (i: number) => void }) {
  const [q, setQ] = useState("");
  const native = "ETH";
  const transfers = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return r.transfers;
    return r.transfers.filter(
      (t) =>
        t.from.includes(s) ||
        t.to.includes(s) ||
        (t.token ?? "").includes(s) ||
        (t.token ? (r.tokens[t.token]?.symbol ?? "").toLowerCase().includes(s) : native.toLowerCase().includes(s)),
    );
  }, [q, r]);

  const byAddress = useMemo(() => {
    const m = new Map<string, typeof r.netChanges>();
    for (const c of r.netChanges) m.set(c.address, [...(m.get(c.address) ?? []), c]);
    return [...m.entries()].sort((a, b) => (a[0] === r.from ? -1 : b[0] === r.from ? 1 : 0));
  }, [r]);

  if (!r.transfers.length) {
    return (
      <EmptyState title="No asset movements reconstructed" icon={<ArrowRightLeft className="size-6" strokeWidth={1.5} />}>
        {r.status === "reverted" ? "Reverted transactions do not move assets. Only the network fee was charged." : "No native value and no token transfer events. Internal ETH transfers are not visible without tracing."}
      </EmptyState>
    );
  }

  return (
    <div className="space-y-6">
      <AssetFlowDiagram r={r} network={network} onEvidence={onEvidence} />
      <h3 className="border-t border-line pt-5 text-sm font-semibold text-ink">Table view</h3>
      {r.pools.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
            Pool interactions <ProvenanceBadge value="inferred" />
          </h3>
          <ul className="space-y-2">
            {r.pools.map((p) => (
              <li key={p.id} className="rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {p.tokenIn && p.tokenOut ? (
                    <>
                      <TokenAmount amount={p.tokenIn.amount} token={p.tokenIn.token} tokens={r.tokens} />
                      <ArrowRight className="size-4 text-ink-3" strokeWidth={1.75} aria-label="for" />
                      <TokenAmount amount={p.tokenOut.amount} token={p.tokenOut.token} tokens={r.tokens} />
                    </>
                  ) : (
                    <span className="text-ink-2">Direction unresolved</span>
                  )}
                  <span className="ml-auto flex items-center gap-1.5">
                    <Badge>{p.protocol.replace("uniswap-", "").toUpperCase()}-style</Badge>
                    <ConfidenceBadge value={p.confidence} />
                  </span>
                </div>
                <p className="mt-2 flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
                  {p.protocol === "uniswap-v4" ? "Pool manager" : "Pool"} <AddressLink address={p.pool} network={network} copy={false} />
                  {p.poolId && (
                    <>
                      · id <Mono className="text-ink-2">{p.poolId.slice(0, 10)}…</Mono>
                    </>
                  )}
                  · log {p.swapLogIndex}
                </p>
                <p className="mt-1 text-[12px] text-ink-3">{p.rationale}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {byAddress.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
            Net balance changes <ProvenanceBadge value="derived" />
          </h3>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-surface-2 text-left text-[12px] text-ink-3">
                <tr>
                  <th className="px-3 py-2 font-medium">Address</th>
                  <th className="px-3 py-2 text-right font-medium">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {byAddress.map(([addr, list]) => (
                  <tr key={addr} className="align-top">
                    <td className="px-3 py-2">
                      <AddressLink address={addr} network={network} token={r.tokens[addr]} kind={r.entities.find((e) => e.address === addr)?.kind} />
                      {addr === r.from && <span className="ml-1 text-[11px] text-ink-3">sender</span>}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex flex-col items-end gap-0.5">
                        {list.map((c, i) => (
                          <span key={i}>
                            {c.kind === "erc721" || c.kind === "erc1155" ? (
                              <span className={c.delta.startsWith("-") ? "text-danger" : "text-accent-text"}>
                                {c.delta.startsWith("-") ? "" : "+"}
                                {c.delta} × #{c.tokenId} {r.tokens[c.token!]?.symbol ?? ""}
                              </span>
                            ) : (
                              <TokenAmount amount={c.delta} token={c.token} tokens={r.tokens} signed />
                            )}
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12px] text-ink-3" data-testid="net-changes-scope">
            {r.transfers.some((t) => t.internal)
              ? "Sum of reconstructed transfers per address, including internal ETH reported by Alchemy (third-party index). Excludes the transaction fee."
              : "Sum of reconstructed transfers per address. Excludes the transaction fee. Internal ETH transfers are not included because they are not observable on this RPC."}
          </p>
        </section>
      )}

      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
            Transfers <ProvenanceBadge value="verified" />
          </h3>
          <label className="relative ml-auto w-full sm:w-64">
            <span className="sr-only">Filter transfers</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.75} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by address or symbol"
              className="h-8 w-full rounded-md border border-line-strong pl-8 pr-2 text-[13px] focus:border-accent focus:outline-none"
            />
          </label>
        </div>
        {transfers.length === 0 ? (
          <EmptyState title="No transfers match this filter" />
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {transfers.map((t) => (
              <li key={t.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
                <span className="w-14 shrink-0 font-mono text-[11px] text-ink-3">{t.internal ? "internal" : t.logIndex === null ? "tx.value" : `log ${t.logIndex}`}</span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm">
                  <AddressLink address={t.from} network={network} token={r.tokens[t.from]} copy={false} />
                  <ArrowRight className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.75} aria-label="to" />
                  <AddressLink address={t.to} network={network} token={r.tokens[t.to]} copy={false} />
                  {t.flag && <Badge tone={t.flag === "mint" ? "accent" : "warn"}>{t.flag}</Badge>}
                  {t.internal && <ProvenanceBadge value={t.provenance} />}
                </span>
                <span className="text-sm sm:text-right">
                  {t.kind === "erc721" ? (
                    <span>
                      NFT #{t.tokenId} <span className="text-ink-2">{r.tokens[t.token!]?.symbol ?? ""}</span>
                    </span>
                  ) : t.kind === "erc1155" ? (
                    <span>
                      {t.amount} × id {t.tokenId} <span className="text-ink-2">{r.tokens[t.token!]?.symbol ?? `${t.token!.slice(0, 6)}…${t.token!.slice(-4)}`}</span>
                    </span>
                  ) : (
                    <span className="flex flex-col items-start sm:items-end">
                      <TokenAmount amount={t.amount} token={t.token} tokens={r.tokens} />
                      {t.scaled && (
                        <span className="text-[12px] text-ink-3" title={`ERC-8056 scaled UI amount from log ${t.scaled.logIndex}`}>
                          {formatAmount(t.scaled.amount, r.tokens[t.token!]?.decimals ?? null)} shares (scaled UI)
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function Entities({ r, network }: { r: TxReconstruction; network: NetworkId }) {
  const rows = [...r.entities].sort((a, b) => b.transferCount - a.transferCount);
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="bg-surface-2 text-left text-[12px] text-ink-3">
          <tr>
            <th className="px-3 py-2 font-medium">Entity</th>
            <th className="px-3 py-2 font-medium">Type</th>
            <th className="px-3 py-2 font-medium">Roles in this transaction</th>
            <th className="px-3 py-2 text-right font-medium">Transfers</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((e) => (
            <tr key={e.address}>
              <td className="px-3 py-2">
                <AddressLink address={e.address} network={network} token={e.token} explorer />
              </td>
              <td className="px-3 py-2 text-ink-2">
                <span className="flex items-center gap-1.5">
                  {KIND_LABEL[e.kind]}
                  {e.kindProvenance === "unavailable" && <ProvenanceBadge value="unavailable" compact />}
                </span>
              </td>
              <td className="px-3 py-2">
                <span className="flex flex-wrap gap-1">
                  {e.roles.map((role) => (
                    <Badge key={role}>{role}</Badge>
                  ))}
                </span>
              </td>
              <td className="px-3 py-2 text-right tabular text-ink-2">{e.transferCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Events({ r, network, highlight }: { r: TxReconstruction; network: NetworkId; highlight: number | null }) {
  const [filter, setFilter] = useState<"all" | "decoded" | "raw">("all");
  const [openRaw, setOpenRaw] = useState<Set<number>>(new Set());
  const logs = r.logs.filter((l) => (filter === "all" ? true : filter === "decoded" ? !!l.event : !l.event));
  if (!r.logs.length) return <EmptyState title="No event logs">{r.status === "reverted" ? "Reverted transactions emit no persistent logs." : "This transaction emitted no events."}</EmptyState>;
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        {(
          [
            ["all", `All (${r.logs.length})`],
            ["decoded", `Decoded (${r.logs.filter((l) => l.event).length})`],
            ["raw", `Not decoded (${r.logs.filter((l) => !l.event).length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setFilter(id)}
            aria-pressed={filter === id}
            className={cx("h-8 rounded-full border px-3 text-[13px]", filter === id ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
          >
            {label}
          </button>
        ))}
      </div>
      <ul className="space-y-2">
        {logs.map((l) => {
          const raw = openRaw.has(l.index) || !l.event;
          return (
            <li
              key={l.index}
              id={`log-${l.index}`}
              className={cx("scroll-mt-24 rounded-lg border p-3 transition-colors", highlight === l.index ? "border-accent bg-accent-soft/50" : "border-line")}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[12px] text-ink-3">#{l.index}</span>
                <span className="text-sm font-medium text-ink">{l.event ? `${l.event.name}` : l.identified ? l.identified.split("(")[0] : "Unrecognised event"}</span>
                {l.event ? <Badge>{l.event.family}</Badge> : l.identified ? <Badge tone="warn" title={`${l.identified}: signature match only, arguments not decoded`}>signature match</Badge> : <Badge tone="neutral">raw</Badge>}
                <span className="ml-auto flex items-center gap-1 text-[12px] text-ink-3">
                  emitted by <AddressLink address={l.address} network={network} token={r.tokens[l.address]} copy={false} />
                </span>
              </div>
              {l.event && l.args.length > 0 && (
                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-[minmax(120px,auto)_1fr]">
                  {l.args.map((a) => (
                    <div key={a.name} className="contents">
                      <dt className="text-ink-3">
                        {a.name} <span className="text-[11px]">{a.type}</span>
                      </dt>
                      <dd className="min-w-0 break-all">
                        {a.type === "address" ? <AddressLink address={a.value} network={network} token={r.tokens[a.value]} /> : <Mono>{a.value}</Mono>}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {l.event && (
                <button
                  className="mt-2 text-[12px] text-ink-3 hover:text-ink"
                  onClick={() =>
                    setOpenRaw((s) => {
                      const n = new Set(s);
                      if (n.has(l.index)) n.delete(l.index);
                      else n.add(l.index);
                      return n;
                    })
                  }
                  aria-expanded={raw}
                >
                  {raw ? "Hide raw log" : "Show raw log"}
                </button>
              )}
              {raw && (
                <div className="mt-2 space-y-1 rounded-md bg-surface-2 p-2 font-mono text-[11.5px] text-ink-2">
                  {l.topics.map((t, i) => (
                    <div key={i} className="break-all">
                      <span className="text-ink-3">topic{i} </span>
                      {t}
                    </div>
                  ))}
                  <div className="break-all">
                    <span className="text-ink-3">data </span>
                    {l.data.length > 1000 ? `${l.data.slice(0, 1000)}… (${(l.data.length - 2) / 2} bytes)` : l.data}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CallData({ r, network }: { r: TxReconstruction; network: NetworkId }) {
  const c = r.call;
  if (r.contractCreated) return <EmptyState title="Contract creation">Calldata is deployment bytecode ({c.inputSize.toLocaleString()} bytes).</EmptyState>;
  if (!c.selector) return <EmptyState title="No calldata">This transaction is a plain value transfer.</EmptyState>;
  return (
    <div className="space-y-4">
      <dl className="grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-[12px] text-ink-3">Selector</dt>
          <dd className="mt-1">
            <Mono>{c.selector}</Mono>
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="flex items-center gap-2 text-[12px] text-ink-3">
            Function match <ProvenanceBadge value={c.match ? "inferred" : "unavailable"} />
          </dt>
          <dd className="mt-1 text-sm">{c.match ? <Mono>{c.match.signature}</Mono> : <span className="text-ink-2">Not in Solace&apos;s signature registry</span>}</dd>
        </div>
      </dl>
      {c.args.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="bg-surface-2 text-left text-[12px] text-ink-3">
              <tr>
                <th className="px-3 py-2 font-medium">Argument</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {c.args.map((a) => (
                <tr key={a.name}>
                  <td className="px-3 py-2">{a.name}</td>
                  <td className="px-3 py-2 font-mono text-[12px] text-ink-3">{a.type}</td>
                  <td className="max-w-[420px] break-all px-3 py-2">
                    {a.type === "address" ? <AddressLink address={a.value} network={network} token={r.tokens[a.value]} /> : <Mono>{a.value.length > 400 ? `${a.value.slice(0, 400)}…` : a.value}</Mono>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[12px] text-ink-3">
        Calldata size: {c.inputSize.toLocaleString()} bytes. Selector matches are inferred because different functions can share a 4-byte selector.
      </p>
    </div>
  );
}
