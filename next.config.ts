import type { NextConfig } from "next";
import { API_CSP } from "./src/lib/server/csp";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Browsers ignore HSTS over plain HTTP, so this is safe in local development.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // PGlite (embedded Postgres for local development and tests) loads its WebAssembly and data files
  // from its own package directory, which breaks when bundled. pg is left to Node for the same reason.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // Execution records are uploaded through a server action (lib/discovery/actions); the importer
  // refuses files over 4 MB (IMPORT_MAX_BYTES), so the request may carry slightly more than that.
  experimental: { serverActions: { bodySizeLimit: "4.5mb" } },
  // The on-chain tools moved under /chain when Solace became an agent investigation platform.
  // Old links keep working (query strings such as ?network= are carried over).
  async redirects() {
    const moved = ["blocks", "transactions", "wallets", "settings", "integrations", "roadmap"];
    return [
      ...moved.map((p) => ({ source: `/${p}`, destination: `/chain/${p}`, permanent: false })),
      { source: "/investigations", destination: "/chain/saved", permanent: false },
      // Solace launched without accounts: old account pages lead straight into the open workspace.
      ...["/login", "/signup", "/forgot-password", "/reset-password"].map((source) => ({ source, destination: "/app", permanent: false })),
      { source: "/onboarding", destination: "/app/connect", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: API_CSP }] },
    ];
  },
};

export default nextConfig;
