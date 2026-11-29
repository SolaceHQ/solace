import { z } from "zod";
import { handle } from "@/lib/server/api";
import { addressSchema } from "@/lib/validation";
import { walletHistory } from "@/lib/services/history";

const q = z.object({
  direction: z.enum(["in", "out"]).default("out"),
  cursor: z.string().regex(/^[A-Za-z0-9_\-:.=]{1,200}$/, "Invalid cursor.").nullable().default(null),
});

export async function GET(req: Request, ctx: RouteContext<"/api/v1/address/[address]/history">) {
  const { address } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  // Bounded work per page: head 1 + provider 1 + token metadata for up to 30 tokens (3 calls each)
  // + uid() for up to 30 official tokens = 122. The cap is that bound, not an arbitrary smaller number
  // that would fail pages with many tokens as "too expensive".
  return handle(req, { cost: 2, maxUpstreamCalls: 122 }, (network) => {
    const p = q.parse({ direction: sp.get("direction") ?? undefined, cursor: sp.get("cursor") });
    return walletHistory(network, addressSchema.parse(address), p.direction, p.cursor);
  });
}
