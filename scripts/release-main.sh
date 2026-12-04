#!/usr/bin/env bash
# Promote an approved commit of the development branch to `main` (the production branch).
# Production releases need the project owner's explicit approval for that commit (see CLAUDE.md
# and docs/release.md). This script only enforces the mechanics; it never decides to release.
#
# Usage: scripts/release-main.sh <commit> [--push] [--create-main]
#   Without --push it is a dry run: every check runs, nothing is pushed.
#   --create-main is required (once) when `main` does not exist yet.
set -euo pipefail

EXPECTED_REPO="https://github.com/SolaceHQ/solace"
EXPECTED_NAME="Gideon Oluwagbotemi"
EXPECTED_EMAIL="116771038+oxgideon@users.noreply.github.com"
DEV_BRANCH="claude/solace-product-engineering-ttnard"
RELEASE_BRANCH="main"
fail() { echo "BLOCKED: $1" >&2; exit 1; }

commit_arg="${1:-}"; shift || true
push=0; create=0
for a in "$@"; do
  case "$a" in
    --push) push=1 ;;
    --create-main) create=1 ;;
    *) fail "unknown option $a" ;;
  esac
done
[[ -n "$commit_arg" && "$commit_arg" != --* ]] || fail "usage: scripts/release-main.sh <commit> [--push] [--create-main]"

# Remove the obsolete oxgideon redirect rule older versions of the push scripts added.
git config --unset-all url."https://github.com/oxgideon/solace".insteadOf 2>/dev/null || true
push_url="$(git remote get-url --push origin)"
[[ "$push_url" == "$EXPECTED_REPO" || "$push_url" == "$EXPECTED_REPO.git" ]] || fail "push URL is $push_url, expected $EXPECTED_REPO"
[[ "$(git config user.name)" == "$EXPECTED_NAME" ]] || fail "user.name is '$(git config user.name)'"
[[ "$(git config user.email)" == "$EXPECTED_EMAIL" ]] || fail "user.email is '$(git config user.email)'"
[[ -z "$(git status --porcelain)" ]] || fail "working tree is not clean"

sha="$(git rev-parse --verify -q "$commit_arg^{commit}")" || fail "$commit_arg is not a commit"
[[ "$(git rev-parse HEAD)" == "$sha" ]] || fail "check out $sha first, so the checks below run on exactly that tree"

# The release must already be pushed to the development branch.
git fetch -q origin "$DEV_BRANCH" || fail "cannot fetch origin/$DEV_BRANCH"
git merge-base --is-ancestor "$sha" FETCH_HEAD || fail "$sha is not on origin/$DEV_BRANCH"

# Every commit it adds to main must carry the owner's identity.
# A failure to reach origin must block, never read as "main does not exist yet".
set +e
main_line="$(git ls-remote --heads origin "refs/heads/$RELEASE_BRANCH")"
rc=$?
set -e
[[ "$rc" == 0 ]] || fail "cannot list branches on origin (git ls-remote exit $rc)"
if [[ -n "$main_line" ]]; then
  git fetch -q origin "refs/heads/$RELEASE_BRANCH" || fail "cannot fetch origin/$RELEASE_BRANCH"
  main_sha="$(git rev-parse FETCH_HEAD)"
  [[ "$main_sha" == "${main_line%%$'\t'*}" ]] || fail "origin/$RELEASE_BRANCH moved during verification; run again"
  git merge-base --is-ancestor "$main_sha" "$sha" || fail "$sha is not a fast-forward of origin/$RELEASE_BRANCH ($main_sha): history would be rewritten"
  [[ "$main_sha" != "$sha" ]] || fail "origin/$RELEASE_BRANCH is already at $sha"
  range="$main_sha..$sha"
  [[ "$create" == 0 ]] || fail "--create-main given, but origin/$RELEASE_BRANCH already exists"
else
  [[ "$create" == 1 ]] || fail "origin/$RELEASE_BRANCH does not exist; pass --create-main to create it at $sha"
  main_sha=""
  range="$sha"
fi
bad="$(git log --format='%h %an <%ae>' "$range" | grep -v "$EXPECTED_NAME <$EXPECTED_EMAIL>" || true)"
[[ -z "$bad" ]] || fail "commits with another author: $bad"

echo "Running the full verification (npm run check) on $sha ..."
npm run check

summary="$RELEASE_BRANCH: ${main_sha:-<new branch>} -> $sha ($(git log -1 --format=%s "$sha"))"
if [[ "$push" == 0 ]]; then
  echo "DRY RUN OK: would push $summary"
  exit 0
fi
git push origin "$sha:refs/heads/$RELEASE_BRANCH"
remote="$(git ls-remote origin "refs/heads/$RELEASE_BRANCH" | cut -f1)"
[[ "$remote" == "$sha" ]] || fail "after the push origin/$RELEASE_BRANCH is $remote, expected $sha"
echo "PUSHED: $summary"
