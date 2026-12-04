# Proposal: a stable release tag for the Python SDK

**Status: proposal. The tag does not exist. Creating and pushing it needs the owner's approval.**

## Why a tag

Today the only way to install the SDK pins a commit on a working branch
(`…solace.git@9997e1f…`). That pin:

- tells a developer nothing about the version;
- disappears if the branch is cleaned up, and then every install breaks;
- does not include the tutorial example, which was added later.

A git tag fixes all three. pip installs from it directly, the raw download URLs work with it, and it
reads as a version.

## The proposal

| | |
| --- | --- |
| Tag name | `sdk-v0.1.0rc1` |
| Kind | Annotated, message `Solace Python SDK 0.1.0rc1 (experimental, invite-only beta)` |
| Commit | The commit on the **default branch** that contains this branch's changes, after review and merge. It must contain both the SDK at version `0.1.0rc1` and `sdk/python/examples/trip_planner/`. |
| Namespace | `sdk-v*`. The repository also holds the web app, so the prefix keeps SDK versions apart from any app releases. |
| Version mapping | Tag `sdk-v<X>` ⇔ `__version__ = "<X>"` in `sdk/python/src/solace_sdk/_version.py` (PEP 440). |

Everything that refers to the tag reads it from one place, `src/lib/ingest/sdkRelease.ts`.
`src/lib/ingest/sdkRelease.test.ts` fails if the SDK version, `requirements.txt`, the SDK README,
the tutorial, the example's README or the SDK page disagree with it.

## Preconditions

1. This branch is reviewed and merged into the default branch.
2. `npm run check` passes on the merge commit.
3. The SDK's own tests pass on Python 3.9 to 3.14 (`cd sdk/python && pytest`).
4. The owner has decided the SDK's licence ([legal-licence-privacy-terms.md](legal-licence-privacy-terms.md)).
   A tag is a publication: without a licence, outside developers have no right to use the code.
5. Someone has run the tutorial once on Windows (PowerShell) and once on macOS. The PowerShell
   commands could not be executed in the environment where the tutorial was written.

## Creating it (for the owner; not done)

```bash
git fetch origin
git tag -a sdk-v0.1.0rc1 <merge-commit-sha> -m "Solace Python SDK 0.1.0rc1 (experimental, invite-only beta)"
git push origin sdk-v0.1.0rc1
scripts/check-sdk-release.sh sdk-v0.1.0rc1
```

`scripts/check-sdk-release.sh <ref>` checks, from a clean temporary directory and over the network,
exactly what a reader does:

1. downloads the three example files from `raw.githubusercontent.com` at that ref;
2. installs `requirements.txt` into a fresh virtual environment;
3. checks that the installed version matches `sdkRelease.ts`;
4. runs the agent without a key and expects the documented message and exit code 1.

It accepts any ref, so the same check can run against a commit before the tag exists.

Recommended alongside: a GitHub tag ruleset protecting `sdk-v*` from being moved or deleted (a
repository setting, so it needs approval).

## After the tag exists

- Remove the two "proposed, not created yet" notes: the availability table in
  `docs/tutorials/python-sdk.md`, and the note under **Install** in `sdk/python/README.md`.
- Never move or delete a published tag. A fix ships as a new version: bump `_version.py` and
  `SDK_VERSION`, then tag `sdk-v0.1.0rc2`. The tests force every document to follow.
- Publishing to PyPI later is a separate decision. It needs the "Private :: Do Not Upload" classifier
  removed, a PyPI project and an approved licence.
