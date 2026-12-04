#!/usr/bin/env bash
# Run the Python SDK test suite on every supported Python version (3.9 to 3.14), each in a throwaway
# environment created by uv (https://docs.astral.sh/uv/). uv downloads an interpreter it does not find.
# Usage: scripts/test-sdk-matrix.sh [versions...]   e.g. scripts/test-sdk-matrix.sh 3.9 3.14
set -uo pipefail
cd "$(dirname "$0")/../sdk/python"
command -v uv >/dev/null || { echo "uv is required: https://docs.astral.sh/uv/" >&2; exit 1; }
VERSIONS=("$@")
[[ ${#VERSIONS[@]} -gt 0 ]] || VERSIONS=(3.9 3.10 3.11 3.12 3.13 3.14)
failed=()
for v in "${VERSIONS[@]}"; do
  echo "=== Python $v"
  if ! uv run --no-project --python "$v" --with "pytest>=8" --with "jsonschema>=4.21" --with-editable . \
      python -m pytest -q -p no:cacheprovider -rs; then
    failed+=("$v")
  fi
done
if [[ ${#failed[@]} -gt 0 ]]; then echo "FAILED on: ${failed[*]}" >&2; exit 1; fi
echo "All passed on: ${VERSIONS[*]}"
