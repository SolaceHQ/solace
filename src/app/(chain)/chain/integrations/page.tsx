"use client";
import { RotateCw } from "lucide-react";
import { NETWORKS, NETWORK_IDS, type NetworkId } from "@/config/chains";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, Button, ErrorState, LoadingBlock, Panel } from "@/components/ui/primitives";
import { Mono } from "@/components/ui/data";
import { useApi } from "@/lib/client/useApi";

interface Health {
  network: NetworkId;
  checkedAt: string;
  rpc: { ok: boolean; host: string; chainId: number | null; latencyMs: number; error: string | null };
  explorer: { ok: boolean; host: string; error: string | null };
}

function NetworkHealth({ network }: { network: NetworkId }) {
  const { data, error, loading, reload, refreshing } = useApi<Health>(`/api/v1/health?network=${network}`);
  return (
    <Panel
      title={NETWORKS[network].name}
      description={data ? `Checked ${new Date(data.checkedAt).toLocaleTimeString()}` : "Live check"}
      actions={
        <Button size="sm" variant="ghost" onClick={reload} disabled={loading || refreshing} aria-label="Re-run checks">
          <RotateCw className="size-3.5" strokeWidth={1.75} /> Check
        </Button>
      }
    >
      {error && <ErrorState message={error.message} code={error.code} onRetry={reload} />}
      {loading && !data && <LoadingBlock rows={3} />}
      {data && (
        <ul className="divide-y divide-line">
          <li className="flex flex-wrap items-center gap-2 py-3 first:pt-0">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">JSON-RPC</p>
              <p className="text-[12px] text-ink-3">
                <Mono>{data.rpc.host}</Mono> · chain ID {data.rpc.chainId ?? "n/a"} · {data.rpc.latencyMs} ms
              </p>
              {data.rpc.error && <p className="mt-1 text-[12px] text-danger">{data.rpc.error}</p>}
            </div>
            <Badge tone={data.rpc.ok ? "success" : "danger"}>{data.rpc.ok ? "Operational" : "Failing"}</Badge>
          </li>
          <li className="flex flex-wrap items-center gap-2 py-3 last:pb-0">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">Blockscout explorer API</p>
              <p className="text-[12px] text-ink-3">
                <Mono>{data.explorer.host}</Mono> · optional, used for full address history
              </p>
              {data.explorer.error && <p className="mt-1 text-[12px] text-warn">{data.explorer.error}</p>}
            </div>
            <Badge tone={data.explorer.ok ? "success" : "warn"}>{data.explorer.ok ? "Operational" : "Unavailable from server"}</Badge>
          </li>
        </ul>
      )}
    </Panel>
  );
}

const ENDPOINTS = [
  ["GET /api/v1/tx/{hash}", "Full transaction reconstruction (schema solace.tx.v1)"],
  ["GET /api/v1/address/{address}?windows=1-4&before={block}", "Wallet state and transfer scan (solace.wallet.v1)"],
  ["GET /api/v1/address/{address}/explorer", "Explorer-indexed transaction history, when reachable"],
  ["GET /api/v1/block/{number|latest}", "Block with transaction summaries (solace.block.v1)"],
  ["GET /api/v1/network", "Live network status (solace.network.v1)"],
  ["GET /api/v1/health", "Data source health checks"],
];

const PLANNED = [
  ["Execution trace ingestion API", "Phase 03", "Accept externally produced execution traces with validation, versioning and access control."],
  ["Developer SDK", "Phase 03", "Typed client for the Solace API and trace submission."],
  ["MCP server", "Phase 04", "Expose reconstruction to agent runtimes through the Model Context Protocol."],
  ["Agent-to-wallet attribution", "Phase 04", "Link agent runs to the on-chain transactions they caused. Not built yet. (Agent execution investigation for OpenHands Cloud is available, as experimental, in the agent workspace.)"],
];

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader eyebrow="On-chain tools" title="Data sources" description="Chain data sources Solace reads from today, checked live, and the public API. Planned integrations are listed separately and are not available." />
      <div className="grid gap-5 lg:grid-cols-2">
        {NETWORK_IDS.map((n) => (
          <NetworkHealth key={n} network={n} />
        ))}
      </div>
      <Panel className="mt-5" title="Solace API" description="Read-only JSON API that powers this interface. Add ?network=testnet for testnet. Rate limited per client." actions={<Badge tone="accent">Available · Beta</Badge>}>
        <ul className="divide-y divide-line">
          {ENDPOINTS.map(([e, d]) => (
            <li key={e} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:gap-4">
              <Mono className="text-ink sm:w-[420px] sm:shrink-0">{e}</Mono>
              <span className="text-[13px] text-ink-2">{d}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel className="mt-5" title="Planned" description="On the roadmap. None of these are implemented yet.">
        <ul className="divide-y divide-line">
          {PLANNED.map(([name, phase, d]) => (
            <li key={name} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="flex items-center gap-2 sm:w-[360px] sm:shrink-0">
                <span className="text-sm font-medium text-ink">{name}</span>
                <Badge>Planned · {phase}</Badge>
              </div>
              <span className="text-[13px] text-ink-2">{d}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
