import { handle } from "@/lib/server/api";
import { blockIdSchema } from "@/lib/validation";
import { blockReport } from "@/lib/services/block";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/block/[id]">) {
  const { id } = await ctx.params;
  return handle(req, 2, (network) => blockReport(network, blockIdSchema.parse(id)));
}
