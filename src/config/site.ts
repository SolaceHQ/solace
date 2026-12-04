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

/** The Solace contract address shown on the homepage. Not presented as verified or audited. */
export const CONTRACT_ADDRESS = "0xbc35e8784ebc805178d616244a95f0a349c3accf";

/** Footer links, exactly as provided by the project owner. */
export const SOLACE_X_URL = "https://x.com/solace_agent?s=11";
export const SOLACE_GITHUB_URL = "https://github.com/SolaceHQ/solace";
