import { z } from "zod";
import { handle } from "@/lib/server/api";
import { addressSchema } from "@/lib/validation";
import { MAX_WALLET_WINDOWS, WALLET_MAX_UPSTREAM_CALLS, walletReport } from "@/lib/services/wallet";

/** An absent or empty query value means "not given" (an empty `before=` must not coerce to block 0). */
const given = (v: string | null) => (v === null || v.trim() === "" ? undefined : v);

const optsSchema = z.object({
  windows: z.coerce.number().int().min(1).max(MAX_WALLET_WINDOWS).default(2),
  before: z.coerce.number().int().min(0).max(1e12).nullable().default(null),
});

export async function GET(req: Request, ctx: RouteContext<"/api/v1/address/[address]">) {
  const { address } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const raw = { windows: given(sp.get("windows")), before: given(sp.get("before")) };
  const parsed = optsSchema.safeParse(raw);
  const cost = parsed.success ? 2 + parsed.data.windows * 2 : 1;
  // The cap is the scan's own bounded worst case (see WALLET_MAX_UPSTREAM_CALLS), so a legitimate
  // busy-wallet scan is never refused as "too expensive"; anything beyond it is a bug, not a scope issue.
  return handle(req, { cost, maxUpstreamCalls: WALLET_MAX_UPSTREAM_CALLS }, (network) => walletReport(network, addressSchema.parse(address), optsSchema.parse(raw)));
}
