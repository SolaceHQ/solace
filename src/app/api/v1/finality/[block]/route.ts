import { z } from "zod";
import { handle } from "@/lib/server/api";
import { finalityFor } from "@/lib/services/finality";

const blockSchema = z.string().regex(/^\d{1,12}$/, "Expected a block number.").transform(Number);

export async function GET(req: Request, ctx: RouteContext<"/api/v1/finality/[block]">) {
  const { block } = await ctx.params;
  // Polled while a transaction or block page is open: live work, kept apart from investigations.
  return handle(req, { cost: 1, maxUpstreamCalls: 7, lane: "live" }, (network) => finalityFor(network, blockSchema.parse(block)));
}
