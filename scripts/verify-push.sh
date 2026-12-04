#!/usr/bin/env bash
# Pre-push verification for Solace. Blocks a push unless every check passes.
# Usage: scripts/verify-push.sh [branch]   (default: current branch)
set -euo pipefail

EXPECTED_REPO="https://github.com/SolaceHQ/solace"
EXPECTED_NAME="Gideon Oluwagbotemi"
EXPECTED_EMAIL="116771038+oxgideon@users.noreply.github.com"
branch="${1:-$(git branch --show-current)}"
fail() { echo "BLOCKED: $1" >&2; exit 1; }

# The repository moved: oxgideon/runline -> oxgideon/solace -> SolaceHQ/solace. Cloud sessions created
# from an old name can restore remote.origin.url to it at startup. These rewrite rules make git resolve
# every old name to the current repository (fetch and push).
git config --unset-all url."https://github.com/oxgideon/solace".insteadOf >/dev/null 2>&1 || true  # old rule
git config --unset-all url."$EXPECTED_REPO".insteadOf >/dev/null 2>&1 || true
git config --add url."$EXPECTED_REPO".insteadOf "https://github.com/oxgideon/runline"
git config --add url."$EXPECTED_REPO".insteadOf "https://github.com/oxgideon/solace"

push_url="$(git remote get-url --push origin)"
[[ "$push_url" == "$EXPECTED_REPO" || "$push_url" == "$EXPECTED_REPO.git" ]] || fail "push URL is $push_url, expected $EXPECTED_REPO"
[[ -n "$branch" && "$branch" != "main" && "$branch" != "master" ]] || fail "refusing to push branch '$branch'"
[[ "$(git config user.name)" == "$EXPECTED_NAME" ]] || fail "user.name is '$(git config user.name)'"
[[ "$(git config user.email)" == "$EXPECTED_EMAIL" ]] || fail "user.email is '$(git config user.email)'"
[[ -z "$(git status --porcelain)" ]] || fail "working tree is not clean"

# Every unpushed commit must carry the expected author.
git fetch -q origin "$branch" 2>/dev/null || true
range="HEAD"
git rev-parse -q --verify "origin/$branch" >/dev/null && range="origin/$branch..HEAD"
bad="$(git log --format='%h %an <%ae>' "$range" | grep -v "$EXPECTED_NAME <$EXPECTED_EMAIL>" || true)"
[[ -z "$bad" ]] || fail "commits with another author: $bad"

# History is preserved: the push must be a fast-forward.
if git rev-parse -q --verify "origin/$branch" >/dev/null; then
  git merge-base --is-ancestor "origin/$branch" HEAD || fail "not a fast-forward of origin/$branch (history would be rewritten)"
fi

echo "OK: $push_url, branch $branch, author $EXPECTED_NAME, clean tree, fast-forward ($(git rev-list --count "$range") commit(s) to push)"
