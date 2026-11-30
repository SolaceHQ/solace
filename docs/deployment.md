# Deployment

Solace has not been deployed. Deploying needs the project owner's explicit approval
(see `CLAUDE.md`). This page records the configuration to apply when that happens.

## Vercel: client identity for rate limiting

Solace rate-limits per client. It identifies a client only by the header named in the
server-side variable `SOLACE_CLIENT_IP_HEADER`. Nothing in a request can choose the header.
Without it, every visitor shares one bucket (2 tokens/s), and a handful of people with the
Overview open would rate-limit each other.

On Vercel, use:

```
SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for
```

Why this header: Vercel's request-header documentation
(https://vercel.com/docs/headers/request-headers, last updated 2025-12-13) describes
`x-vercel-forwarded-for` as identical to `x-forwarded-for`, which Vercel overwrites ("do not
forward external IPs", to prevent IP spoofing). It also notes that `x-forwarded-for` could be
overwritten by a proxy placed on top of Vercel, while `x-vercel-forwarded-for` is not.

Automatic default on Vercel: when `SOLACE_CLIENT_IP_HEADER` is not set and Solace runs on Vercel,
it uses `x-vercel-forwarded-for` anyway. Vercel sets the `VERCEL=1` system variable at build and
runtime (https://vercel.com/docs/environment-variables/system-environment-variables, last updated
2026-07-15). That variable is tied to the project's "Enable access to System Environment Variables"
setting. If that setting is off, `VERCEL` may be absent and Solace falls back to the shared bucket,
so setting the variable explicitly (below) is still the reliable choice. `SOLACE_CLIENT_IP_HEADER=none`
forces the shared bucket.

Each client has two buckets of 120 tokens refilling at 2 per second. The "live" bucket covers
network status, latest block and finality polling. The "investigation" bucket covers wallet,
transaction and history requests. An expensive investigation can then never stop the live views,
including those of other visitors sharing a bucket. A request's after-the-fact charge can leave a
bucket at most one full bucket in debt, so even the most expensive single request blocks that client's
investigations for about a minute at most.

How Solace treats the value (`src/lib/server/rateLimit.ts`):

- It must be exactly one valid IPv4 or IPv6 address. A comma-separated list, a port, brackets,
  out-of-range octets or any other malformed value falls back to the shared bucket. The same
  applies when the header is absent. That is strict, but it can never be used to bypass the limit.
- Raw client IPs are never logged or returned. Bucket keys are a salted hash of the IP. If the
  header is missing or malformed, the server logs one warning per process naming only the header
  and the reason, never the value.

### Manual step in the Vercel dashboard (when ready to deploy)

Nothing has been set in any Vercel project. When the owner approves the first deployment:

1. Open the Solace project in the Vercel dashboard, then **Settings**, then **Environment Variables**.
2. Add a variable with key `SOLACE_CLIENT_IP_HEADER` and value `x-vercel-forwarded-for`.
3. Select the **Preview** and **Production** environments. Development is not needed: locally no
   edge sets the header and requests use the shared bucket.
4. Save. Environment variable changes apply to new deployments, so deploy (or redeploy) after adding it.
5. After deploying, check the runtime logs. A recurring
   `[ratelimit] x-vercel-forwarded-for is configured but the request's value was missing` warning
   would mean requests are not carrying the header.

### Other server-side variables

All optional; see `.env.example`. None of them is needed for a first deployment:

- `SOLACE_RPC_URL_*`: alternative primary RPC.
- `SOLACE_RPC_FALLBACK_URL_*`: fallback RPC.
- `SOLACE_ALCHEMY_*`: indexed-data provider.

A paid provider needs the owner's approval.

## The agent workspace (no accounts)

Solace launches without accounts. Every visitor can open the workspace; agent connections and
investigations are stored in an anonymous workspace tied to the browser by a random, HttpOnly cookie
(only its SHA-256 is stored). Workspaces unused for 30 days are deleted with everything in them.
Without `DATABASE_URL`, a Vercel deployment still serves the public site, the example investigation
and the on-chain tools, but connecting an agent says workspaces are not available yet.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Production | Postgres (for example a Neon free-tier database). Tables are created on first use. |
| `SOLACE_SECRET_KEY` | Production | Encrypts stored agent API keys (AES-256-GCM). Long random string; keep it stable. |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | No | Cloudflare Turnstile bot check when connecting an agent. Off until both are set. |
| `NEXT_PUBLIC_SOLACE_X_URL` | No | Official X account. The "Follow us on X" button stays hidden until it is set. |

Abuse limits (in memory, per server instance): new workspaces per client (20 per hour; 500 per hour
overall when clients cannot be told apart), at most 5 agent connections per workspace, and
per-workspace and per-client limits on connecting, verifying and investigating. Per-client limits use
the client identity described above (`x-vercel-forwarded-for` on Vercel).

Never set `SOLACE_ALLOW_LOCAL_AGENT_URL` outside tests and local development (it is ignored on Vercel).

### Agent integrations

OpenHands Cloud is the only connectable integration and is marked experimental: it follows the
published OpenHands Cloud API reference but has not yet been verified against a live account. Solace
only calls `https://app.all-hands.dev` with a user's key (no arbitrary URLs, so the server cannot be
pointed at internal addresses) and only sends read requests.
