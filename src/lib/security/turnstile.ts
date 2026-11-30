import "server-only";

/**
 * Cloudflare Turnstile (bot check), prepared but optional. It is active only when BOTH
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set; until then every check passes and
 * no widget is shown, so nothing has to be configured to run Solace. Turnstile has a free plan.
 *
 * When enabled, forms that write (connecting an agent) carry the widget's token in the
 * "cf-turnstile-response" field and the server verifies it with Cloudflare's siteverify endpoint.
 */
export const TURNSTILE_FIELD = "cf-turnstile-response";

export function turnstileSiteKey(): string | null {
  const site = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  return site && process.env.TURNSTILE_SECRET_KEY?.trim() ? site : null;
}

export async function verifyTurnstile(token: string | null, remoteIp?: string): Promise<{ ok: boolean; reason?: string }> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret || !turnstileSiteKey()) return { ok: true }; // not configured: no check
  if (!token || token.length > 2048) return { ok: false, reason: "Complete the bot check and try again." };
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set("remoteip", remoteIp);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8_000) });
    const json = (await res.json().catch(() => null)) as { success?: boolean } | null;
    return json?.success ? { ok: true } : { ok: false, reason: "The bot check did not pass. Try again." };
  } catch {
    return { ok: false, reason: "The bot check could not be verified. Try again." };
  }
}
