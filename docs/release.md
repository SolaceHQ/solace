# Release workflow (solace-new on Vercel)

Every production release needs the project owner's explicit approval of a specific commit. Nothing
here is to be run without it. Configuration reference: [deployment.md](deployment.md).

## Branches

| Branch | Role | Who moves it |
| --- | --- | --- |
| `claude/solace-product-engineering-ttnard` | Development. Every verified change lands here (`scripts/verify-push.sh`). Vercel builds Preview deployments from it once Git is connected. | Development sessions, through the normal workflow in `CLAUDE.md` |
| `main` | Production. Only commits the owner approved for release, fast-forwarded from the development branch. Vercel's production branch. | Only `scripts/release-main.sh`, after approval |

Repository: `https://github.com/SolaceHQ/solace`, owned by the SolaceHQ GitHub organization
(transferred from `oxgideon/solace`). Both push scripts refuse any other `origin`, and fail if
`origin` cannot be reached rather than checking against stale remote-tracking refs.

`main` never gets its own commits: it is always an earlier or equal point of the development branch,
so production is always a commit that was already verified and previewed. Hotfixes go through the
development branch too. Not created yet.

`scripts/release-main.sh <commit>` (dry run by default; `--push` to release) refuses unless:

- `origin` is `https://github.com/SolaceHQ/solace`, user name and email are the expected ones, and the tree is clean;
- `origin` can be reached: a failed `ls-remote` or fetch blocks the release;
- the commit is checked out and is already on `origin/claude/solace-product-engineering-ttnard`;
- `main` would move forward without rewriting history (`--create-main` the first time);
- every commit it adds carries the owner's identity;
- `npm run check` passes on that exact tree.

After pushing, it confirms that `origin/main` is at the commit.

Branch protection for `main` (no force push, no deletion) is worth enabling where the GitHub plan
allows it. The repository is now owned by the SolaceHQ organization, so the organization's plan
decides this: on GitHub Free, protected branches and rulesets are not available for private
repositories. Check the organization's plan before relying on it.

## Connecting Git to solace-new (one time, not done yet)

Order matters. When Vercel connects a repository, the production branch defaults to the repository's
default branch, which is currently the development branch. A push before step 3 could therefore
build production.

1. The owner approves the first release commit `R`. No pushes to the development branch until step 4.
2. Vercel dashboard, solace-new, **Settings**, **Git**: connect `SolaceHQ/solace`. The Vercel GitHub
   app must be installed on the SolaceHQ organization with access to this private repository
   (an installation on the owner's personal account does not cover it).
3. Immediately set the production branch to `main` (Settings, **Environments**, **Production**,
   Branch Tracking). Check it reads `main` before going on.
4. Create `main` at `R`: `scripts/release-main.sh R --create-main` (dry run), then the same with
   `--push`. The push to `main` makes Vercel build the first Git-based production deployment,
   recorded with commit `R`.

From then on, a push to the development branch creates a Preview deployment (Preview variables,
preview database), and a release is `scripts/release-main.sh <commit> --push`.

Alternative without Git (one-off): a CLI production build of a clean checkout of `R`
(`vercel deploy --prod` from a fresh clone, so no untracked files are uploaded). Do not promote an
existing preview deployment: it was built with Preview variables.

## Release checklist

### Before the release (all must hold)

- [ ] The owner has approved commit `R` for production.
- [ ] `npm run check` passed on `R` (typecheck, lint, unit, build, e2e); `release-main.sh` runs it again.
- [ ] A Preview deployment of `R` was checked by the owner (connect flow, example investigation, `/chain`).
- [ ] Production Neon database exists and is separate from the preview database.
- [ ] Production variables are set and scoped to **Production**: `DATABASE_URL`, `SOLACE_SECRET_KEY`,
      and the recommended `SOLACE_CLIENT_IP_HEADER`. Check names and scopes in the dashboard or
      through the API (names and scopes only, never values).
- [ ] The project framework is `nextjs` and its Node.js version is the one tested.
- [ ] The current production deployment id is noted (for rollback).

### Release

- [ ] `scripts/release-main.sh R --push` (or the one-off CLI build above).
- [ ] The new deployment's build log shows `Detected Next.js version` and
      `Running onBuildComplete from Vercel`, and lists the routes. The deployment reports
      framework `nextjs` and commit `R`.
- [ ] `solace-new-jet.vercel.app` now points to the new deployment.

### After the release (on `https://solace-new-jet.vercel.app`)

- [ ] `/`, `/pricing`, `/app`, `/app/connect`, `/app/investigations/example`, `/chain` and `/docs` load (200).
- [ ] `/api/v1/health` and `/api/v1/network` answer with JSON. An old URL such as `/login` redirects to `/app`.
- [ ] SDK ingestion is off: `POST /api/v1/ingest` answers `404` with `INGEST_DISABLED`, the workspace
      navigation has no **SDK** link, and `/app/sdk` says "Not enabled on this deployment".
- [ ] An existing workspace (a browser that used production before the release) still opens with its
      data, and **Settings** lists it under **Browsers and recovery** as the browser that created it.
- [ ] `/app/recover` loads. In a test workspace, a transfer link attaches a second private window
      once, and a second use is refused. Delete the test workspace afterwards.
- [ ] Neon shows the new tables (`workspace_sessions`, `workspace_transfers`, `ingest_*`) and
      `workspace_sessions` has one row per existing workspace.
- [ ] The domain is public: it answers without a Vercel login (Deployment Protection covers only preview URLs).
- [ ] In a fresh private window: opening `/app` and reading stores nothing. Connecting OpenHands with a
      deliberately wrong key is rejected and saves nothing. No API key appears in any page or response.
- [ ] Runtime logs for the first requests: no `DatabaseNotConfigured`, no `SOLACE_SECRET_KEY is not set`,
      no TLS or connection errors, no `sslmode` deprecation warning, and no recurring
      `[ratelimit] ... was missing` warning.
- [ ] Neon shows the Solace tables (`workspaces`, `agents`, `investigations`, ...) created in the production database.
- [ ] Response headers: `Content-Security-Policy` with a nonce, `Strict-Transport-Security`, no `vercel.live`
      in production's CSP.
- [ ] Record the release: commit, deployment id, date, who approved.

### Rollback

- **Application problem after a release:** Vercel **Instant Rollback** (Deployments, the previous
  production deployment, Instant Rollback). It switches the domain back without a rebuild, using
  that deployment's variables. Check the plan's limits in the dashboard at the time; the Hobby plan
  may allow rolling back only to the immediately previous production deployment. After a rollback,
  Vercel stops assigning new production builds to the domain until one is promoted, so fix forward
  on the development branch, release the fix, and confirm the domain points to it.
- **First release:** the current production deployment (`0c421a7`, no routes, 404) is not worth
  rolling back to. If the first release fails, fix forward. Removing the production variables does
  not help: the build would still be live.
- **Database:** schema changes are additive (`CREATE ... IF NOT EXISTS`), so a code rollback needs no
  database rollback. Neon's point-in-time restore (within the free plan's history window) is the
  last resort for data.
- **Secrets:** never "roll back" `SOLACE_SECRET_KEY`. Changing it breaks stored agent connections.
- Never force-push `main` to undo a release. Release a newer fixed commit instead.
