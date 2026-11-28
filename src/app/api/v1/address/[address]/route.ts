import { z } from "zod";
import { handle } from "@/lib/server/api";
import { addressSchema } from "@/lib/validation";
import { walletReport } from "@/lib/services/wallet";

const optsSchema = z.object({
  windows: z.coerce.number().int().min(1).max(4).default(2),
  before: z.coerce.number().int().min(0).max(1e12).nullable().default(null),
});

export async function GET(req: Request, ctx: RouteContext<"/api/v1/address/[address]">) {
  const { address } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const parsed = optsSchema.safeParse({ windows: sp.get("windows") ?? undefined, before: sp.get("before") ?? null });
  const cost = parsed.success ? 2 + parsed.data.windows * 2 : 1;
  return handle(req, { cost, maxUpstreamCalls: 320 }, (network) => walletReport(network, addressSchema.parse(address), optsSchema.parse({ windows: sp.get("windows") ?? undefined, before: sp.get("before") ?? null })));
}
