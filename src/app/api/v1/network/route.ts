import { handle } from "@/lib/server/api";
import { networkStatus } from "@/lib/services/network";

export async function GET(req: Request) {
  return handle(req, 1, (network) => networkStatus(network));
}
