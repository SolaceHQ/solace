"use client";
import { useState } from "react";
import { NETWORKS, NETWORK_IDS, type NetworkId } from "@/config/chains";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button, Panel } from "@/components/ui/primitives";
import { clearAllStored, setPrefs, useHistory, useInvestigations, usePrefs } from "@/lib/client/storage";

export default function SettingsPage() {
  const prefs = usePrefs();
  const inv = useInvestigations();
  const hist = useHistory();
  const [cleared, setCleared] = useState(false);
  return (
    <>
      <PageHeader eyebrow="On-chain tools" title="On-chain settings" description="On-chain tool preferences are stored in this browser only; they are not sent to a server or linked to your Solace account." />
      <div className="max-w-3xl space-y-5">
        <Panel title="Default network" description="Used when a link does not specify a network.">
          <fieldset className="space-y-2">
            <legend className="sr-only">Default network</legend>
            {NETWORK_IDS.map((n) => (
              <label key={n} className="flex cursor-pointer items-center gap-3 rounded-lg border border-line p-3 has-[:checked]:border-accent has-[:checked]:bg-accent-soft/50">
                <input type="radio" name="network" value={n} checked={prefs.network === n} onChange={() => setPrefs({ network: n as NetworkId })} className="size-4 accent-[var(--accent)]" />
                <span>
                  <span className="block text-sm font-medium">{NETWORKS[n].name}</span>
                  <span className="block text-[12px] text-ink-3">Chain ID {NETWORKS[n].chainId}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </Panel>
        <Panel title="Wallet scan depth" description={`Default number of ${NETWORKS.mainnet.maxLogBlockSpan.toLocaleString("en-US")}-block windows scanned when opening a wallet. More windows cover more history but take longer and use more of the public RPC budget.`}>
          <label className="flex items-center gap-3 text-sm">
            Windows
            <select value={prefs.walletWindows} onChange={(e) => setPrefs({ walletWindows: Number(e.target.value) })} className="h-9 rounded-lg border border-line-strong bg-surface px-2">
              {[1, 2, 3, 4].map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
        </Panel>
        <Panel title="Local data" description={`${inv.length} saved investigations, ${hist.length} recent lookups.`}>
          <p className="mb-3 text-[13px] text-ink-2">Clearing removes saved investigations, notes, history and preferences from this browser. Export your investigations first if you want to keep them.</p>
          <Button
            variant="danger"
            onClick={() => {
              if (window.confirm("Delete all local Solace data from this browser?")) {
                clearAllStored();
                setCleared(true);
              }
            }}
          >
            Clear all local data
          </Button>
          {cleared && (
            <p role="status" className="mt-2 text-[13px] text-accent-text">
              Local data cleared.
            </p>
          )}
        </Panel>
      </div>
    </>
  );
}
