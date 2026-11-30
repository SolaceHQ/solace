import "server-only";

/**
 * Outgoing email through a pluggable sender:
 *  - RESEND_API_KEY and EMAIL_FROM set: Resend's HTTP API (free tier; configured by the owner).
 *  - SOLACE_TEST_OUTBOX=1 (automated tests only, never on Vercel): kept in memory for the test to read.
 *  - otherwise in development: the message is written to the server log.
 *  - otherwise in production: not sent; the caller tells the user email is not configured.
 */
export interface Email {
  to: string;
  subject: string;
  text: string;
}

const g = globalThis as unknown as { __solaceOutbox?: Email[] };
export const testOutboxEnabled = () => process.env.SOLACE_TEST_OUTBOX === "1" && process.env.VERCEL !== "1";
export const testOutbox = () => (g.__solaceOutbox ??= []);

export function emailConfigured(): boolean {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM) || testOutboxEnabled() || process.env.NODE_ENV !== "production";
}

export async function sendEmail(m: Email): Promise<{ delivered: boolean }> {
  if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    return { delivered: !!res?.ok };
  }
  if (testOutboxEnabled()) {
    testOutbox().push(m);
    return { delivered: true };
  }
  if (process.env.NODE_ENV !== "production") {
    console.info(`[email] (development, not sent) to ${m.to}: ${m.subject}\n${m.text}`);
    return { delivered: true };
  }
  return { delivered: false };
}
