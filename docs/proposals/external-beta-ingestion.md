# Proposal: safely enabling SDK ingestion for external beta users

**Status (2026-12-05): production ingestion is enabled with self-serve admission, on the owner's
explicit approval. The open items are listed in [docs/ingestion.md](../ingestion.md#capacity-and-limits).**

## Where things stand

- SDK ingestion is off in Production (`404 INGEST_DISABLED`), and Production has no `SOLACE_INGEST_*`
  variables.
- It has been tested end to end only on Preview deployments, which sit behind Vercel's login and
  share one set of Preview variables. **Preview is not a viable endpoint for external developers.**
- The limits are provisional, sized for 3 to 5 workspaces on Vercel Hobby and a free Neon database
  (`src/lib/ingest/limits.ts`, `docs/ingestion.md`).

## Recommended endpoint: Production, with the flag on and admission closed by default

Use www.solace.fast itself, rather than a separate beta deployment:

- It is already the SDK's default endpoint, so developers would not need `SOLACE_ENDPOINT` at all.
  That is one fewer step in the tutorial and one fewer way to get stuck.
- A separate public deployment would be new infrastructure: a second project, a second database and
  a second set of variables, with costs and drift.
- The beta's isolation already comes from per-workspace admission and the limits, not from the
  hostname.

## Prerequisites (all need decisions or approval)

1. **Hosting terms.** `docs/ingestion.md` records that Vercel Hobby is for *personal,
   non-commercial use only*. Whether an external beta of the product fits that, or needs a paid plan,
   is the owner's decision (billing).
2. **Neon limits.** The free plan's storage and compute limits are still unverified (neon.com was
   blocked from the development environment). Confirm them in the Neon console and size
   `SOLACE_INGEST_GLOBAL_EVENTS` and the per-workspace limits to fit.
3. **Admission without redeploys:** [beta-admission.md](beta-admission.md). Without it, every admission
   is a Production variable change plus a redeploy.
4. **A kill switch that works in seconds.** Today `SOLACE_INGEST_ENABLED=0` also needs a redeploy.
   With database admission, revoking admissions stops ingestion at once. Add a database-backed
   "ingestion paused" flag, checked on each request, for a full stop without a deployment.
5. **Legal:** a privacy policy and terms of service, linked from the SDK page (the SDK's licence is
   decided: Apache-2.0)
   ([legal-licence-privacy-terms.md](legal-licence-privacy-terms.md)).
6. **The release tag**, so the tutorial's commands work ([sdk-release-tag.md](sdk-release-tag.md)).
7. **A Neon restore point** taken right before the first Production enablement. The existing one
   must not be deleted without the owner's approval.

## Rollout in stages

Each stage needs the owner's go-ahead. Each has an exit check, and a rollback that takes effect
within minutes.

| Stage | What changes | Exit check before the next stage | Rollback |
| --- | --- | --- | --- |
| 0. Rehearsal | Deploy the release candidate to Preview. Run the whole tutorial there, plus `scripts/check-sdk-release.sh`. | Tutorial passes end to end; `npm run check` green. | None needed. |
| 1. Flag on, nobody admitted | Production: `SOLACE_INGEST_ENABLED=1`, no admissions. Deploy. | Ingest answers `INGEST_NOT_ENABLED` for every workspace, and the SDK page offers no keys; the OpenHands workflow is unchanged (the flows `e2e/flag-off.spec.ts` covers); no runtime errors for 24 h. | Unset the flag and redeploy (or the database pause flag). |
| 2. Internal | Admit one or two internal workspaces. Run the tutorial against www.solace.fast. | A week of real use within limits; database size measured; no unexpected invocations or CPU. | Revoke admissions (immediate). |
| 3. Friendly external | Up to 5 invited developers. | Feedback collected; no limit or abuse incidents; costs within plan. | Revoke admissions; pause flag. |
| 4. Announce | Publish the tutorial and the video. | n/a | As above. |

**What to watch at every stage:**

- Vercel runtime errors and logs for `/api/v1/ingest`.
- Monthly invocations and active CPU against the plan.
- The Neon database size.
- `ingest_global_usage` against `SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS`.
- `429`/`503` rates, and failed authentications (bad-key floods are invocations too; Vercel's firewall
  is the backstop).

## What not to do

- Do not open ingestion to every workspace (`SOLACE_INGEST_WORKSPACES=*`) in Production. That is for
  tests only.
- Do not announce before stage 3 is stable. The tutorial would send people to a beta that can't take
  them.
- Do not raise limits before the Neon numbers are known.
