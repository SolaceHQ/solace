import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { randomToken } from "./crypto";

/**
 * Google sign-in (OAuth 2.0 authorization code flow with PKCE and a state check). Enabled only when
 * GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set; the button is hidden otherwise.
 * Redirect URI to register in Google Cloud Console: {SOLACE_APP_URL}/api/auth/google/callback
 */
export const googleEnabled = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

export const GOOGLE_STATE_COOKIE = "solace_google_oauth";

export function googleStart(origin: string, next: string) {
  const state = randomToken(24);
  const verifier = randomToken(48);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", process.env.GOOGLE_CLIENT_ID!);
  url.searchParams.set("redirect_uri", `${origin}/api/auth/google/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return { url: url.toString(), cookie: JSON.stringify({ state, verifier, next }) };
}

const userInfo = z.object({ sub: z.string().min(1), email: z.string().email(), email_verified: z.boolean(), name: z.string().optional() });

/** Exchange the code and read the verified Google identity. Throws on any mismatch or failure. */
export async function googleFinish(origin: string, code: string, verifier: string): Promise<z.infer<typeof userInfo>> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${origin}/api/auth/google/callback`,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) throw new Error("Google did not accept the sign-in code.");
  const { access_token } = (await tokenRes.json()) as { access_token?: string };
  if (!access_token) throw new Error("Google returned no access token.");
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(10_000) });
  if (!infoRes.ok) throw new Error("Google profile could not be read.");
  const info = userInfo.parse(await infoRes.json());
  if (!info.email_verified) throw new Error("This Google account's email is not verified.");
  return info;
}
