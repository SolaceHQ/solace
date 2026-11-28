/**
 * Content Security Policy for HTML documents. Scripts are allowed only with the
 * per-request nonce ('strict-dynamic' lets Next's nonce'd bootstrap load its chunks).
 * Styles allow 'unsafe-inline' because React style attributes and next/font use inline
 * styles; style injection is far lower risk than script injection.
 * The browser talks only to this origin (all chain access is proxied by the API).
 */
export function buildDocumentCsp(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** API responses are JSON only: nothing may execute or be framed. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";
