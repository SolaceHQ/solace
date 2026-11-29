import { handle, LIVE_ROUTE_DEADLINE_MS } from "@/lib/server/api";
import { networkStatus } from "@/lib/services/network";

export async function GET(req: Request) {
  // 27 calls per source; the cap allows one primary attempt plus one fallback attempt (with its chain-id check).
  return handle(req, { cost: 1, maxUpstreamCalls: 60, deadlineMs: LIVE_ROUTE_DEADLINE_MS, lane: "live" }, (network) => networkStatus(network));
}
