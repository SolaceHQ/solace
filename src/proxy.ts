import { NextResponse, type NextRequest } from "next/server";
import { buildDocumentCsp } from "@/lib/server/csp";

/** Per-request CSP nonce for HTML documents (see lib/server/csp.ts). */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildDocumentCsp(nonce, process.env.NODE_ENV === "development");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  // The requested path, for "log in and come back here" redirects from protected layouts.
  // Always overwritten here, so a client cannot supply its own.
  requestHeaders.set("x-solace-path", `${request.nextUrl.pathname}${request.nextUrl.search}`.slice(0, 500));
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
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
