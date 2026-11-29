import { handle, LIVE_ROUTE_DEADLINE_MS } from "@/lib/server/api";
import { blockIdSchema } from "@/lib/validation";
import { blockReport } from "@/lib/services/block";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/block/[id]">) {
  const { id } = await ctx.params;
  // 3 calls per source; the cap allows one primary attempt plus one fallback attempt (with its chain-id check).
  return handle(req, { cost: 2, maxUpstreamCalls: 12, deadlineMs: LIVE_ROUTE_DEADLINE_MS, lane: "live" }, (network) => blockReport(network, blockIdSchema.parse(id)));
}
