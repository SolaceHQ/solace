import "server-only";
import { headers } from "next/headers";

/**
 * The app's public origin, for links in emails and OAuth redirects. In production it must come from
 * SOLACE_APP_URL: deriving it from the Host header would let a forged header put an attacker's domain
 * into a password-reset email. In development and tests the request's own origin is used.
 */
export async function appUrl(): Promise<string | null> {
  const configured = process.env.SOLACE_APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NODE_ENV === "production" && process.env.SOLACE_TEST_OUTBOX !== "1") return null;
  const h = await headers();
  const host = h.get("host");
  if (!host) return null;
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() ?? (/^(localhost|127\.0\.0\.1)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}
