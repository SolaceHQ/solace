import { handle } from "@/lib/server/api";
import { txHashSchema } from "@/lib/validation";
import { reconstructTransaction } from "@/lib/services/transaction";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/tx/[hash]">) {
  const { hash } = await ctx.params;
  return handle(req, { cost: 3, maxUpstreamCalls: 200 }, (network) => reconstructTransaction(network, txHashSchema.parse(hash)));
}
