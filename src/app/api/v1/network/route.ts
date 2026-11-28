import { handle } from "@/lib/server/api";
import { networkStatus } from "@/lib/services/network";

export async function GET(req: Request) {
  return handle(req, { cost: 1, maxUpstreamCalls: 30 }, (network) => networkStatus(network));
}
