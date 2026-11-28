import "server-only";
import { z } from "zod";
import { isDataSourceError } from "@/lib/chain/errors";
import { clientKeyFrom, takeToken } from "./rateLimit";
import { networkSchema } from "@/lib/validation";
import type { NetworkId } from "@/config/chains";

export interface ApiError {
  error: { code: string; message: string };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });

/**
 * Shared handler: per-client rate limit, input validation, typed error mapping.
 * Upstream error details are reduced to safe messages; stack traces never leave the server.
 */
export async function handle(req: Request, cost: number, fn: (network: NetworkId) => Promise<unknown>): Promise<Response> {
  const rl = takeToken(clientKeyFrom(req), cost);
  if (!rl.ok) {
    return json({ error: { code: "RATE_LIMITED", message: "Too many requests. Slow down and retry." } }, 429, {
      "retry-after": String(rl.retryAfter),
    });
  }
  try {
    const url = new URL(req.url);
    const network = networkSchema.parse(url.searchParams.get("network") ?? undefined);
    return json(await fn(network));
  } catch (e) {
    if (e instanceof z.ZodError) {
      return json({ error: { code: "INVALID_INPUT", message: e.issues[0]?.message ?? "Invalid input." } }, 400);
    }
    if (isDataSourceError(e)) {
      if (e.status >= 500) console.warn(`[api] ${new URL(req.url).pathname.split("/").slice(0, 4).join("/")} ${e.code}`);
      return json({ error: { code: e.code, message: e.message } }, e.status);
    }
    console.error("[api] unexpected error", e instanceof Error ? e.message : "unknown");
    return json({ error: { code: "INTERNAL", message: "Unexpected server error." } }, 500);
  }
}
