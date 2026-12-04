#!/usr/bin/env bash
# Check a published SDK ref the way a tutorial reader uses it: download the example files from GitHub,
# install the SDK from requirements.txt into a fresh virtual environment, check the version, and run
# the agent without a key (it must say so and exit 1). Needs network access, python3 and git.
#
#   scripts/check-sdk-release.sh [ref]     # default: the tag in src/lib/ingest/sdkRelease.ts
#
# Reads nothing from this checkout except the expected tag and version. Sends nothing to Solace.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(sed -n 's/^export const SDK_VERSION = "\(.*\)";$/\1/p' src/lib/ingest/sdkRelease.ts)
REF=${1:-sdk-v$VERSION}
[ -n "$VERSION" ] || { echo "could not read SDK_VERSION from src/lib/ingest/sdkRelease.ts" >&2; exit 2; }
BASE="https://raw.githubusercontent.com/SolaceHQ/solace/$REF/sdk/python/examples/trip_planner"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
echo "== ref $REF, expecting SDK $VERSION, in $WORK"

for f in agent.py requirements.txt .env.example; do curl -fsSLO "$BASE/$f"; done
echo "ok: downloaded agent.py, requirements.txt, .env.example"

# requirements.txt pins the release tag. To check another ref (a commit before the tag exists),
# install from that ref instead, with the same requirement otherwise.
if [ "$REF" != "sdk-v$VERSION" ]; then
  sed -i.bak "s#@sdk-v$VERSION#@$REF#" requirements.txt
fi

python3 -m venv .venv
.venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt
GOT=$(.venv/bin/python -c "import solace_sdk; print(solace_sdk.__version__)")
[ "$GOT" = "$VERSION" ] || { echo "FAIL: installed $GOT, expected $VERSION" >&2; exit 1; }
echo "ok: installed solace_sdk $GOT"

set +e
OUT=$(env -u SOLACE_INGEST_KEY -u SOLACE_ENDPOINT .venv/bin/python agent.py 2>&1)
CODE=$?
set -e
echo "$OUT" | grep -q "Nothing was sent: the SDK is disabled because SOLACE_INGEST_KEY is not set." && [ "$CODE" = 1 ] \
  || { echo "FAIL: unexpected output (exit $CODE):" >&2; echo "$OUT" >&2; exit 1; }
echo "ok: without a key the agent runs, reports that nothing was sent, and exits 1"
echo "PASS: $REF"
