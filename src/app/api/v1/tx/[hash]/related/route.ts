import { handle } from "@/lib/server/api";
import { txHashSchema } from "@/lib/validation";
import { relatedTransactions } from "@/lib/services/related";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/tx/[hash]/related">) {
  const { hash } = await ctx.params;
  return handle(req, { cost: 4, maxUpstreamCalls: 260 }, (network) => relatedTransactions(network, txHashSchema.parse(hash)));
}
