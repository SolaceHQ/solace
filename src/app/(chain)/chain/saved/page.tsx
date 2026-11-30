"use client";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Boxes, Download, Search, Trash2, Upload, Wallet } from "lucide-react";
import { NETWORKS } from "@/config/chains";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, Button, Dialog, EmptyState, Panel, cx } from "@/components/ui/primitives";
import { Mono } from "@/components/ui/data";
import { RecentLookups } from "@/components/investigation/RecentLookups";
import { hrefAddress, hrefBlock, hrefTx } from "@/lib/client/network";
import { clearHistory, deleteInvestigation, setStored, updateInvestigation, useInvestigations, type SavedInvestigation } from "@/lib/client/storage";
import { download } from "@/lib/client/report";
import { shortHex } from "@/lib/format/units";

const ICON = { tx: ArrowLeftRight, address: Wallet, block: Boxes };
const KIND_LABEL = { tx: "Transaction", address: "Wallet", block: "Block" };

export default function InvestigationsPage() {
  const list = useInvestigations();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | SavedInvestigation["kind"]>("all");
  const [sort, setSort] = useState<"updated" | "created" | "title">("updated");
  const [editing, setEditing] = useState<SavedInvestigation | null>(null);
  const [note, setNote] = useState("");
  const [title, setTitle] = useState("");
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return list
      .filter((i) => (kind === "all" || i.kind === kind) && (!s || i.title.toLowerCase().includes(s) || i.ref.includes(s) || i.note.toLowerCase().includes(s)))
      .sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title) : (sort === "created" ? b.createdAt : b.updatedAt).localeCompare(sort === "created" ? a.createdAt : a.updatedAt)));
  }, [list, q, kind, sort]);

  const importFile = async (f: File) => {
    try {
      const data = JSON.parse(await f.text());
      const items = (Array.isArray(data?.investigations) ? data.investigations : []) as SavedInvestigation[];
      const valid = items.filter(
        (i) => i && typeof i.id === "string" && ["tx", "address", "block"].includes(i.kind) && typeof i.ref === "string" && /^(0x[0-9a-f]{40}|0x[0-9a-f]{64}|\d{1,12})$/.test(i.ref) && i.network in NETWORKS,
      );
      const byId = new Map(list.map((i) => [i.id, i]));
      for (const i of valid)
        byId.set(i.id, { ...i, title: String(i.title ?? "").slice(0, 120), note: String(i.note ?? "").slice(0, 5000), summary: String(i.summary ?? "").slice(0, 240) });
      setStored("investigations", [...byId.values()]);
      setImportMsg(`Imported ${valid.length} investigation${valid.length === 1 ? "" : "s"}${items.length !== valid.length ? `, skipped ${items.length - valid.length} invalid` : ""}.`);
    } catch {
      setImportMsg("Import failed: the file is not a Solace workspace export.");
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="On-chain tools"
        title="Saved investigations"
        description="Saved transactions, wallets and blocks with your notes. Stored locally in this browser; export to back up or share."
        actions={
          <>
            <input ref={fileRef} type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            <Button size="sm" onClick={() => fileRef.current?.click()}>
              <Upload className="size-3.5" strokeWidth={1.75} /> Import
            </Button>
            <Button size="sm" disabled={!list.length} onClick={() => download(`solace-workspace-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ schema: "solace.workspace.v1", exportedAt: new Date().toISOString(), investigations: list }, null, 2), "application/json")}>
              <Download className="size-3.5" strokeWidth={1.75} /> Export all
            </Button>
          </>
        }
      />
      {importMsg && (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface px-4 py-2 text-[13px] text-ink-2">
          {importMsg}
        </p>
      )}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel
          title={`Saved (${list.length})`}
          actions={
            <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort" className="h-8 rounded-md border border-line-strong bg-surface px-2 text-[13px]">
              <option value="updated">Last updated</option>
              <option value="created">Date created</option>
              <option value="title">Title</option>
            </select>
          }
        >
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {(["all", "tx", "address", "block"] as const).map((k) => (
              <button
                key={k}
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={cx("h-8 rounded-full border px-3 text-[13px]", kind === k ? "border-accent bg-accent-soft font-medium text-ink" : "border-line-strong text-ink-2 hover:bg-surface-2")}
              >
                {k === "all" ? "All" : `${KIND_LABEL[k]}s`}
              </button>
            ))}
            <label className="relative ml-auto w-full sm:w-64">
              <span className="sr-only">Search investigations</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.75} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles, notes, hashes" className="h-8 w-full rounded-md border border-line-strong pl-8 pr-2 text-[13px] focus:border-accent focus:outline-none" />
            </label>
          </div>
          {rows.length === 0 ? (
            <EmptyState title={list.length ? "No investigations match" : "No saved investigations yet"}>
              {list.length ? "Try a different filter." : "Open any transaction or wallet and choose “Save investigation”."}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((i) => {
                const Icon = ICON[i.kind];
                const href = i.kind === "tx" ? hrefTx(i.ref, i.network) : i.kind === "address" ? hrefAddress(i.ref, i.network) : hrefBlock(i.ref, i.network);
                return (
                  <li key={i.id} className="flex items-start gap-3 py-3">
                    <Icon className="mt-1 size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <Link href={href} className="text-sm font-medium text-ink hover:text-accent-text">
                        {i.title}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
                        <Badge>{KIND_LABEL[i.kind]}</Badge>
                        <Mono>{i.kind === "block" ? `#${i.ref}` : shortHex(i.ref, 8, 6)}</Mono>
                        {i.network !== "mainnet" && <Badge tone="warn">{NETWORKS[i.network].shortName}</Badge>}
                        <span>Updated {new Date(i.updatedAt).toLocaleDateString()}</span>
                      </div>
                      {i.note && <p className="mt-1.5 line-clamp-2 text-[13px] text-ink-2">{i.note}</p>}
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditing(i);
                          setNote(i.note);
                          setTitle(i.title);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${i.title}`}
                        onClick={() => {
                          if (window.confirm(`Delete “${i.title}”? This cannot be undone.`)) deleteInvestigation(i.id);
                        }}
                      >
                        <Trash2 className="size-3.5" strokeWidth={1.75} />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        <Panel
          title="Recent lookups"
          actions={
            <Button size="sm" variant="ghost" onClick={() => clearHistory()}>
              Clear
            </Button>
          }
        >
          <RecentLookups limit={20} />
        </Panel>
      </div>
      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title="Edit investigation"
        footer={
          <>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!title.trim()}
              onClick={() => {
                if (editing) updateInvestigation(editing.id, { note: note.slice(0, 5000), title: title.trim().slice(0, 120) });
                setEditing(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <label className="block">
          <span className="text-[13px] font-medium">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="mt-1 h-10 w-full rounded-lg border border-line-strong px-3 text-sm focus:border-accent focus:outline-none" />
        </label>
        <label className="mt-4 block">
          <span className="text-[13px] font-medium">Analyst note</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={6} maxLength={5000} className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2 text-sm focus:border-accent focus:outline-none" />
        </label>
      </Dialog>
    </>
  );
}
