import { NextResponse, type NextRequest } from "next/server";
import { buildDocumentCsp, cspOptionsFromEnv } from "@/lib/server/csp";

/** Mirrors lib/workspace/identity (which is server-only and cannot be imported here). */
const WORKSPACE_COOKIE = "solace_workspace";
const WORKSPACE_DAYS = 30;

/** Per-request CSP nonce for HTML documents (see lib/server/csp.ts). */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildDocumentCsp(nonce, cspOptionsFromEnv());
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  // Sliding workspace cookie: a visit by the browser that holds a workspace keeps the cookie for
  // another WORKSPACE_DAYS (the database expiry is extended by currentWorkspace). Nothing is created.
  const token = request.cookies.get(WORKSPACE_COOKIE)?.value;
  if (token && token.length <= 200 && request.nextUrl.pathname.startsWith("/app")) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() ?? request.nextUrl.protocol.replace(":", "");
    response.cookies.set(WORKSPACE_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: proto === "https", path: "/", expires: new Date(Date.now() + WORKSPACE_DAYS * 86_400_000) });
  }
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|icon.svg|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
