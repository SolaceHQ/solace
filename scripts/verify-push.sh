#!/usr/bin/env bash
# Pre-push verification for Solace. Blocks a push unless every check passes.
# Usage: scripts/verify-push.sh [branch]   (default: current branch)
set -euo pipefail

EXPECTED_REPO="https://github.com/SolaceHQ/solace"
EXPECTED_NAME="Gideon Oluwagbotemi"
EXPECTED_EMAIL="116771038+oxgideon@users.noreply.github.com"
branch="${1:-$(git branch --show-current)}"
fail() { echo "BLOCKED: $1" >&2; exit 1; }

# The repository moved from oxgideon/solace (earlier oxgideon/runline) to SolaceHQ/solace.
# Earlier versions of this script added an insteadOf rule redirecting .../runline to
# oxgideon/solace; remove it so no old rewrite can steer a fetch or push.
git config --unset-all url."https://github.com/oxgideon/solace".insteadOf 2>/dev/null || true

push_url="$(git remote get-url --push origin)"
[[ "$push_url" == "$EXPECTED_REPO" || "$push_url" == "$EXPECTED_REPO.git" ]] || fail "push URL is $push_url, expected $EXPECTED_REPO"
[[ -n "$branch" && "$branch" != "main" && "$branch" != "master" ]] || fail "refusing to push branch '$branch'"
[[ "$(git config user.name)" == "$EXPECTED_NAME" ]] || fail "user.name is '$(git config user.name)'"
[[ "$(git config user.email)" == "$EXPECTED_EMAIL" ]] || fail "user.email is '$(git config user.email)'"
[[ -z "$(git status --porcelain)" ]] || fail "working tree is not clean"

# Read the remote's current state. Never fall back to remote-tracking refs (origin/*): they can
# be stale, or exist for a branch the remote does not have. Any failure to reach origin blocks.
set +e
heads="$(git ls-remote --heads origin)"
rc=$?
set -e
[[ "$rc" == 0 ]] || fail "cannot list branches on origin (git ls-remote exit $rc)"
remote_sha="$(awk -v ref="refs/heads/$branch" '$2 == ref { print $1 }' <<<"$heads")"

if [[ -n "$remote_sha" ]]; then
  git fetch -q origin "refs/heads/$branch" || fail "cannot fetch origin/$branch"
  [[ "$(git rev-parse FETCH_HEAD)" == "$remote_sha" ]] || fail "origin/$branch moved during verification; run again"
  # History is preserved: the push must be a fast-forward.
  git merge-base --is-ancestor "$remote_sha" HEAD || fail "not a fast-forward of origin/$branch ($remote_sha): history would be rewritten"
  exclude=("$remote_sha")
  target="origin/$branch at ${remote_sha:0:7}"
else
  # New branch: the commits to push are those not on any branch the remote has.
  exclude=()
  while read -r sha; do
    [[ -n "$sha" ]] && git cat-file -e "$sha^{commit}" 2>/dev/null && exclude+=("$sha")
  done < <(cut -f1 <<<"$heads")
  target="new branch origin/$branch"
fi

# Every unpushed commit must carry the expected author.
not_args=(); [[ "${#exclude[@]}" -gt 0 ]] && not_args=(--not "${exclude[@]}")
bad="$(git log --format='%h %an <%ae>' HEAD "${not_args[@]}" | grep -v "$EXPECTED_NAME <$EXPECTED_EMAIL>" || true)"
[[ -z "$bad" ]] || fail "commits with another author: $bad"
count="$(git rev-list --count HEAD "${not_args[@]}")"

echo "OK: $push_url, branch $branch ($target), author $EXPECTED_NAME, clean tree, fast-forward ($count commit(s) to push)"
