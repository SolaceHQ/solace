"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button, EmptyState, Panel } from "@/components/ui/primitives";
import { RecentLookups } from "@/components/investigation/RecentLookups";
import { hrefAddress, useNetwork } from "@/lib/client/network";
import { useInvestigations } from "@/lib/client/storage";
import { Mono } from "@/components/ui/data";
import { shortHex } from "@/lib/format/units";

export default function WalletsPage() {
  const router = useRouter();
  const network = useNetwork();
  const [v, setV] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const saved = useInvestigations().filter((i) => i.kind === "address");
  return (
    <>
      <PageHeader eyebrow="Wallets" title="Wallet intelligence" description="Inspect any wallet or contract: current state, token transfer history in an explicit block range, counterparties and token flows." />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-5">
          <Panel title="Investigate an address">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const a = v.trim().toLowerCase();
                if (!/^0x[0-9a-f]{40}$/.test(a)) return setErr("Enter a valid address: 0x followed by 40 hexadecimal characters.");
                router.push(hrefAddress(a, network));
              }}
              className="flex flex-col gap-2 sm:flex-row"
            >
              <label htmlFor="addr" className="sr-only">
                Address
              </label>
              <input
                id="addr"
                value={v}
                onChange={(e) => {
                  setV(e.target.value);
                  setErr(null);
                }}
                placeholder="0x…"
                spellCheck={false}
                aria-invalid={!!err}
                className="h-10 min-w-0 flex-1 rounded-lg border border-line-strong px-3 font-mono text-sm focus:border-accent focus:outline-none"
              />
              <Button type="submit" variant="primary">
                Investigate
              </Button>
            </form>
            {err && (
              <p role="alert" className="mt-2 text-[13px] text-danger">
                {err}
              </p>
            )}
          </Panel>
          <Panel title="Saved wallet investigations">
            {saved.length === 0 ? (
              <EmptyState title="No saved wallets">Open a wallet and choose “Save investigation” to keep it here with your notes.</EmptyState>
            ) : (
              <ul className="divide-y divide-line">
                {saved.map((s) => (
                  <li key={s.id}>
                    <Link href={hrefAddress(s.ref, s.network)} className="flex flex-col gap-0.5 py-2.5 hover:text-accent-text sm:flex-row sm:items-center sm:gap-3">
                      <span className="text-sm font-medium">{s.title}</span>
                      <Mono className="text-ink-3">{shortHex(s.ref, 8, 6)}</Mono>
                      <span className="text-[12px] text-ink-3 sm:ml-auto">{s.summary}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <Panel title="Recently viewed wallets">
          <RecentLookups kind="address" />
        </Panel>
      </div>
    </>
  );
}
