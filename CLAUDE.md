# Solace: standing instructions

Project owner's standing instructions. They apply to every session in this repository.

## Product scope
- Solace is execution reconstruction infrastructure for Robinhood Chain only. Follow the roadmap phases in order (Phase 1: on-chain execution reconstruction). Do not start later phases or unrelated features.
- Data integrity first: never fabricate data, relationships or guarantees. Label everything verified, derived, inferred or unavailable; inferred claims carry evidence and confidence.
- No paid services or infrastructure without explicit approval.

## Delivery workflow
1. Inspect, plan briefly, implement, then verify with `npm run check` (type-check, lint, unit tests, production build, Playwright). All must pass.
2. Commit with the owner's identity (repo-local git config): `Gideon Oluwagbotemi <116771038+oxgideon@users.noreply.github.com>`. Never re-author commits, never rewrite pushed history.
3. Run `scripts/verify-push.sh`, then push to the private repository `https://github.com/oxgideon/solace` on the working branch. Completed, verified roadmap features are pushed automatically; no per-push approval is needed.
4. Confirm local and remote match before starting the next deliverable.
5. Never deploy anything without the owner's explicit approval.

## Repository name
The repository was renamed from `runline` to `solace`. Cloud sessions created from the old name restore `origin` to `.../runline` at startup. `scripts/verify-push.sh` adds a git `insteadOf` rule so fetches and pushes resolve to `.../solace` regardless. New sessions should be started with the `oxgideon/solace` repository selected.
