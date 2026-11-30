import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/auth/appUrl";
import { GOOGLE_STATE_COOKIE, googleEnabled, googleStart } from "@/lib/auth/google";
import { safeNext } from "@/lib/auth/session";

export async function GET(req: NextRequest) {
  const origin = await appUrl();
  if (!googleEnabled() || !origin) return NextResponse.redirect(new URL("/login?error=google-unavailable", req.url));
  const next = safeNext(req.nextUrl.searchParams.get("next"), "");
  const { url, cookie } = googleStart(origin, next);
  const res = NextResponse.redirect(url);
  res.cookies.set(GOOGLE_STATE_COOKIE, cookie, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/api/auth/google",
    maxAge: 600,
  });
  return res;
}
