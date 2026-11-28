import { handle } from "@/lib/server/api";
import { addressSchema } from "@/lib/validation";
import { explorerAddressTxs } from "@/lib/services/explorer";

const PAGE_KEYS = ["block_number", "index", "items_count", "fee", "hash", "inserted_at", "value"];

export async function GET(req: Request, ctx: RouteContext<"/api/v1/address/[address]/explorer">) {
  const { address } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  // Only forward known, bounded pagination keys to the upstream explorer.
  const page: Record<string, string> = {};
  for (const k of PAGE_KEYS) {
    const v = sp.get(k);
    if (v && /^[0-9a-zA-Z:._\-TZ+]{1,80}$/.test(v)) page[k] = v;
  }
  return handle(req, { cost: 1, maxUpstreamCalls: 1 }, (network) =>
    explorerAddressTxs(network, addressSchema.parse(address), Object.keys(page).length ? page : null),
  );
}
