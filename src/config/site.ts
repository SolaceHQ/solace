/**
 * Public-site settings that must not be invented.
 *
 * NEXT_PUBLIC_SOLACE_X_URL: the official Solace account on X. It does not exist yet, so the
 * "Follow us on X" call to action stays hidden until this is set to an https://x.com/... or
 * https://twitter.com/... URL.
 */
export function officialXUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_SOLACE_X_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && ["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}
