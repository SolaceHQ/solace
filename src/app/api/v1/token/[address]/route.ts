import { handle } from "@/lib/server/api";
import { addressSchema } from "@/lib/validation";
import { tokenReport } from "@/lib/services/token";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/token/[address]">) {
  const { address } = await ctx.params;
  return handle(req, { cost: 1, maxUpstreamCalls: 8 }, (network) => tokenReport(network, addressSchema.parse(address)));
}
