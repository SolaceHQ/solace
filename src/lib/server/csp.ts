/**
 * Content Security Policy for HTML documents. Scripts are allowed only with the
 * per-request nonce ('strict-dynamic' lets Next's nonce'd bootstrap load its chunks).
 * Styles allow 'unsafe-inline' because React style attributes and next/font use inline
 * styles; style injection is far lower risk than script injection.
 * The browser talks only to this origin (all chain access is proxied by the API).
 */
export interface CspOptions {
  /** next dev: allows eval (React refresh) and the HMR websocket. */
  dev?: boolean;
  /** Cloudflare Turnstile configured: its widget script, iframe and API. */
  turnstile?: boolean;
  /**
   * Vercel preview deployment (VERCEL_ENV=preview): allows the Vercel Toolbar (comments, feedback),
   * which Vercel injects on previews and which runs in an iframe from vercel.live. Sources are the
   * ones Vercel documents for the toolbar. Never set for production, so production keeps
   * frame-src 'none' and talks only to its own origin.
   */
  vercelToolbar?: boolean;
}

/** Which policy variant a request gets, from server configuration only (never from the request). */
export function cspOptionsFromEnv(env: Record<string, string | undefined> = process.env): CspOptions {
  return {
    dev: env.NODE_ENV === "development",
    turnstile: !!(env.NEXT_PUBLIC_TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY),
    vercelToolbar: env.VERCEL_ENV === "preview",
  };
}

export function buildDocumentCsp(nonce: string, opts: CspOptions = {}): string {
  const { dev = false, turnstile = false, vercelToolbar = false } = opts;
  const src = (...hosts: (string | false)[]) => hosts.filter(Boolean).map((h) => ` ${h}`).join("");
  const cf = turnstile && "https://challenges.cloudflare.com";
  const live = vercelToolbar && "https://vercel.live";
  const frames = src(cf, live).trim();
  return [
    "default-src 'self'",
    // Under 'strict-dynamic' host sources are ignored by CSP3 browsers; vercel.live is listed for older ones.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${src(live)}${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'unsafe-inline'${src(live)}`,
    `img-src 'self' data: blob:${src(live, vercelToolbar && "https://vercel.com")}`,
    `font-src 'self'${src(live, vercelToolbar && "https://assets.vercel.com")}`,
    `connect-src 'self'${src(cf, live, vercelToolbar && "wss://ws-us3.pusher.com")}${dev ? " ws: wss:" : ""}`,
    `frame-src ${frames || "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** API responses are JSON only: nothing may execute or be framed. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";
