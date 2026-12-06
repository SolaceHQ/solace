import "server-only";
import { NETWORKS, type NetworkId } from "@/config/chains";
import type { Hex } from "@/lib/reconstruct/types";
import { z } from "zod";
import { cache } from "@/lib/server/cache";

const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const addressRef = z.object({ hash: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }).nullable().optional();
const pageSchema = z.object({
  items: z
    .array(
      z.object({
        hash,
        block_number: z.number().int().nonnegative().nullable().optional(),
        block: z.number().int().nonnegative().nullable().optional(),
        timestamp: z.string().nullable().optional(),
        from: addressRef,
        to: addressRef,
        value: z.string().regex(/^\d+$/).optional(),
        status: z.string().nullable().optional(),
        result: z.string().optional(),
        method: z.string().max(100).nullable().optional(),
      }),
    )
    .max(1000)
    .optional(),
  next_page_params: z.record(z.string(), z.union([z.string(), z.number()]).nullable()).nullable().optional(),
});

/**
 * Optional enrichment from the official Blockscout explorer API (v2).
 * Used only for full address transaction history, which the RPC cannot index.
 * Failures are reported as unavailable; nothing is substituted.
 */
export interface ExplorerTx {
  hash: Hex;
  blockNumber: number | null;
  timestamp: string | null;
  from: Hex | null;
  to: Hex | null;
  value: string;
  status: "success" | "reverted" | "pending" | "unknown";
  method: string | null;
}

/** Server-side override (tests, self-hosted explorer). Defaults to the official explorer API. */
function explorerApiBase(network: NetworkId): string {
  return process.env[`SOLACE_EXPLORER_API_URL_${network.toUpperCase()}`] || NETWORKS[network].explorerApiUrl;
}

export type ExplorerResult =
  | { available: true; source: string; items: ExplorerTx[]; nextPageParams: Record<string, string> | null }
  | { available: false; source: string; reason: string };

export async function explorerAddressTxs(
  network: NetworkId,
  address: Hex,
  page: Record<string, string> | null,
): Promise<ExplorerResult> {
  const base = explorerApiBase(network);
  const source = new URL(NETWORKS[network].explorerApiUrl).host;
  const qs = page ? `?${new URLSearchParams(page).toString()}` : "";
  const key = `explorer:${network}:${address}:${qs}`;
  // Optional free-tier key (e.g. Blockscout PRO API) for deployments whose IPs the public explorer
  // challenges. Server-side only; never logged or returned.
  const apiKey = process.env.SOLACE_EXPLORER_API_KEY?.trim();
  const keyQs = apiKey ? `${qs ? "&" : "?"}apikey=${encodeURIComponent(apiKey)}` : "";
  return cache.wrap(key, 15_000, async (): Promise<ExplorerResult> => {
    let res: Response;
    try {
      res = await fetch(`${base}/addresses/${address}/transactions${qs}${keyQs}`, {
        redirect: "error",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
    } catch {
      return { available: false, source, reason: "Explorer API could not be reached." };
    }
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 404) return { available: true, source, items: [], nextPageParams: null };
    if (!res.ok || !type.includes("json")) {
      return {
        available: false,
        source,
        reason:
          res.status === 403 || res.status === 503
            ? `Explorer API refused the request from this server (HTTP ${res.status}, likely bot protection).`
            : res.status === 429
              ? "Explorer API rate limit reached."
              : `Explorer API responded with HTTP ${res.status}.`,
      };
    }
    // Third-party data: validated before use. A malformed page is reported as unavailable, never guessed at.
    let parsed: z.infer<typeof pageSchema>;
    try {
      const r = pageSchema.safeParse(await res.json());
      if (!r.success) return { available: false, source, reason: "Explorer API returned data in an unexpected format." };
      parsed = r.data;
    } catch {
      return { available: false, source, reason: "Explorer API returned a malformed response." };
    }
    const body = parsed;
    const items = (body.items ?? []).map(
      (i): ExplorerTx => ({
        hash: i.hash.toLowerCase() as Hex,
        blockNumber: i.block_number ?? i.block ?? null,
        timestamp: i.timestamp ?? null,
        from: (i.from?.hash?.toLowerCase() as Hex) ?? null,
        to: (i.to?.hash?.toLowerCase() as Hex) ?? null,
        value: i.value ?? "0",
        status: i.status === "ok" ? "success" : i.status === "error" ? "reverted" : i.result === "pending" ? "pending" : "unknown",
        method: i.method ?? null,
      }),
    );
    const next = body.next_page_params
      ? Object.fromEntries(Object.entries(body.next_page_params).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)]))
      : null;
    return { available: true, source, items, nextPageParams: next };
  });
}

export async function explorerHealth(network: NetworkId): Promise<{ ok: boolean; status: number | null; reason: string | null }> {
  return cache.wrap(`explorerhealth:${network}`, 60_000, async () => {
    try {
      const res = await fetch(`${explorerApiBase(network)}/stats`, {
        signal: AbortSignal.timeout(8_000),
        cache: "no-store",
      });
      const json = (res.headers.get("content-type") ?? "").includes("json");
      return { ok: res.ok && json, status: res.status, reason: res.ok && json ? null : `HTTP ${res.status}${json ? "" : " (non-JSON, likely bot protection)"}` };
    } catch {
      return { ok: false, status: null, reason: "Unreachable" };
    }
  });
}
