import { z } from "zod";
import { handle } from "@/lib/server/api";
import { resolveOfficial } from "@/lib/services/token";

const q = z.string().trim().min(1, "Query is required.").max(64, "Query is too long.");

export async function GET(req: Request) {
  return handle(req, { cost: 1, maxUpstreamCalls: 0 }, (network) => resolveOfficial(network, q.parse(new URL(req.url).searchParams.get("q") ?? "")));
}
