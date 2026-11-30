import { NextResponse, type NextRequest } from "next/server";
import { testOutbox, testOutboxEnabled } from "@/lib/auth/email";

/**
 * Automated tests only: the most recent email sent to an address. Exists only when
 * SOLACE_TEST_OUTBOX=1 and never on Vercel; everywhere else it is a plain 404.
 */
export function GET(req: NextRequest) {
  if (!testOutboxEnabled()) return new NextResponse(null, { status: 404 });
  const to = req.nextUrl.searchParams.get("to")?.toLowerCase();
  const mail = [...testOutbox()].reverse().find((m) => m.to.toLowerCase() === to);
  return mail ? NextResponse.json(mail) : new NextResponse(null, { status: 404 });
}
