import "server-only";
import { db } from "@/lib/db";
import { randomToken, sha256 } from "./crypto";
import { emailConfigured, sendEmail } from "./email";
import { endAllSessions } from "./session";
import { findUserByEmail, setPassword } from "./users";

const RESET_MINUTES = 60;

/**
 * Start a password reset. The answer is the same whether or not the account exists (no account
 * discovery). Returns `false` only when email cannot be sent at all on this deployment.
 */
export async function requestPasswordReset(email: string, appUrl: string): Promise<boolean> {
  if (!emailConfigured()) return false;
  const u = await findUserByEmail(email);
  if (!u) return true;
  const token = randomToken();
  const d = await db();
  // One active link per account: earlier unused links stop working.
  await d.query("UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [u.id]);
  await d.query("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [sha256(token), u.id, new Date(Date.now() + RESET_MINUTES * 60_000).toISOString()]);
  const link = `${appUrl.replace(/\/$/, "")}/reset-password?token=${token}`;
  await sendEmail({
    to: u.email,
    subject: "Reset your Solace password",
    text: `Someone asked to reset the password for this Solace account.\n\nReset it here (valid for ${RESET_MINUTES} minutes, single use):\n${link}\n\nIf this wasn't you, ignore this email; your password stays the same.`,
  });
  return true;
}

export type ResetResult = { ok: true; userId: string } | { ok: false; reason: "invalid" | "expired" | "used" };

/** Set a new password with a reset token. Single use; ends every existing session of the account. */
export async function completePasswordReset(token: string, password: string): Promise<ResetResult> {
  const d = await db();
  const [r] = await d.query<{ user_id: string; expires_at: string | Date; used_at: string | Date | null }>("SELECT user_id, expires_at, used_at FROM password_resets WHERE token_hash = $1", [sha256(token)]);
  if (!r) return { ok: false, reason: "invalid" };
  if (r.used_at) return { ok: false, reason: "used" };
  if (new Date(r.expires_at).getTime() < Date.now()) return { ok: false, reason: "expired" };
  // Mark used first, conditionally, so two concurrent submissions cannot both succeed.
  const claimed = await d.query("UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL RETURNING user_id", [sha256(token)]);
  if (!claimed.length) return { ok: false, reason: "used" };
  await setPassword(r.user_id, password);
  await endAllSessions(r.user_id);
  return { ok: true, userId: r.user_id };
}
