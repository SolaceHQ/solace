# Solace: standing instructions

Project owner's standing instructions. They apply to every session in this repository.

## Product scope
- Solace is an AI agent intelligence and forensic investigation platform: it reconstructs what AI agents did (tool calls, inputs and outputs, failures, retries) from their frameworks' own records and reports evidence-backed findings. OpenHands is the first integration; other frameworks are listed as planned until they are built and verified.
- The Robinhood Chain execution reconstruction (transactions, asset flow, related transactions, wallets, blocks) remains a supported capability, offered contextually as the on-chain tools under `/chain`, not in the product's main navigation.
- Solace launches without accounts (owner decision): the workspace is open to every visitor, and data lives in anonymous per-browser workspaces. Do not reintroduce authentication or any mandatory sign-up without the owner's approval.
- Do not start unrelated features or major product directions without the owner's approval.
- Never present an integration, connection or metric as working or real when it is not: unbuilt integrations are "planned", unverified ones "experimental", and illustrative content is labelled "Example".
- Data integrity first: never fabricate data, relationships or guarantees. Label everything verified, derived, inferred or unavailable; inferred claims carry evidence and confidence.
- No paid services or infrastructure without explicit approval.

## Delivery workflow
1. Inspect, plan briefly, implement, then verify with `npm run check` (type-check, lint, unit tests, production build, Playwright). All must pass.
2. Commit with the owner's identity (repo-local git config): `Gideon Oluwagbotemi <116771038+oxgideon@users.noreply.github.com>`. Never re-author commits, never rewrite pushed history.
3. Run `scripts/verify-push.sh`, then push to the private repository `https://github.com/SolaceHQ/solace` on the working branch. Completed, verified roadmap features are pushed automatically; no per-push approval is needed.
4. Confirm local and remote match before starting the next deliverable.
5. Never deploy anything without the owner's explicit approval.

## Repository
The repository is `SolaceHQ/solace` (`https://github.com/SolaceHQ/solace`), owned by the SolaceHQ GitHub organization. It was transferred from the owner's personal account (`oxgideon/solace`, originally named `runline`). Commits still carry the owner's personal identity above; the organization owns the repository, not the commits.
`scripts/verify-push.sh` and `scripts/release-main.sh` accept only `https://github.com/SolaceHQ/solace` as `origin` and refuse the old `oxgideon/solace` and `oxgideon/runline` URLs; they also remove the obsolete `insteadOf` redirect rule earlier versions added. If a session's `origin` points at an old URL, run `git remote set-url origin https://github.com/SolaceHQ/solace`. New sessions should be started with the `SolaceHQ/solace` repository selected.
