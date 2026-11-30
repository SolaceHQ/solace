import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { appUrl } from "@/lib/auth/appUrl";
import { GOOGLE_STATE_COOKIE, googleEnabled, googleFinish } from "@/lib/auth/google";
import { safeNext, startSession } from "@/lib/auth/session";
import { createUser, EmailTaken, findUserByEmail, findUserByGoogle, linkGoogle } from "@/lib/auth/users";
import { logActivity, onboardingStep, setOnboardingStep } from "@/lib/workspace/service";

function sameString(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Google OAuth callback. Signs in the account linked to this Google identity; otherwise links it to
 * the account with the same (Google-verified) email; otherwise creates a new account.
 */
export async function GET(req: NextRequest) {
  const origin = await appUrl();
  const fail = (code = "google") => {
    const res = NextResponse.redirect(new URL(`/login?error=${code}`, origin ?? req.url));
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    return res;
  };
  if (!googleEnabled() || !origin) return fail("google-unavailable");

  let saved: { state?: unknown; verifier?: unknown; next?: unknown };
  try {
    saved = JSON.parse(req.cookies.get(GOOGLE_STATE_COOKIE)?.value ?? "{}");
  } catch {
    return fail();
  }
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const code = req.nextUrl.searchParams.get("code") ?? "";
  if (typeof saved.state !== "string" || typeof saved.verifier !== "string" || !code || !sameString(state, saved.state)) return fail();

  let destination: string;
  try {
    const info = await googleFinish(origin, code, saved.verifier);
    let user = await findUserByGoogle(info.sub);
    if (!user) {
      const byEmail = await findUserByEmail(info.email);
      if (byEmail) {
        await linkGoogle(byEmail.id, info.sub);
        user = byEmail;
      } else {
        try {
          user = await createUser(info.email, null, info.name ?? null, info.sub);
          await setOnboardingStep(user.id, "welcome");
          await logActivity(user.id, "account-created", "Account created with Google");
        } catch (e) {
          if (e instanceof EmailTaken) return fail();
          throw e;
        }
      }
    }
    await startSession(user.id);
    const done = (await onboardingStep(user.id)) === "done";
    destination = done ? safeNext(typeof saved.next === "string" ? saved.next : null) : "/onboarding";
  } catch (e) {
    console.error("[auth] google sign-in failed:", (e as Error)?.message?.slice(0, 120));
    return fail(/not verified/.test(String((e as Error)?.message)) ? "google-unverified" : "google");
  }
  const res = NextResponse.redirect(new URL(destination, origin));
  res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
  return res;
}
