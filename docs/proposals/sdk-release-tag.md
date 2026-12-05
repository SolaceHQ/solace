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
| Tag name | `sdk-v0.1.0rc2` |
| Kind | Annotated, message `Solace Python SDK 0.1.0rc2 (experimental, invite-only beta)` |
| Commit | The commit on the **default branch** that contains this branch's changes, after review and merge. It must contain both the SDK at version `0.1.0rc2` and `sdk/python/examples/trip_planner/`. |
| Namespace | `sdk-v*`. The repository also holds the web app, so the prefix keeps SDK versions apart from any app releases. |
| Version mapping | Tag `sdk-v<X>` ⇔ `__version__ = "<X>"` in `sdk/python/src/solace_sdk/_version.py` (PEP 440). |

Everything that refers to the tag reads it from one place, `src/lib/ingest/sdkRelease.ts`.
`src/lib/ingest/sdkRelease.test.ts` fails if the SDK version, `requirements.txt`, the SDK README,
the tutorial, the example's README or the SDK page disagree with it.

## Version: `0.1.0rc2` (decided by the owner, 2026-12-05)

Commit `9997e1f` was shared as an install reference and is the commit Production serves; its SDK
reports `0.1.0rc1`. Since then the SDK's behaviour changed (the fork guard, the IDNA import, its own
connections so `install_opener()` no longer applies, two new `stats()` keys, the
`FORK_DURING_REQUEST` code) and it gained a licence. Reusing `0.1.0rc1` would give two different
packages the same version in `solace_sdk.__version__`, in the `sdk_version` Solace records with every
event, and in bug reports, and pip can treat an environment that already has `0.1.0rc1` as up to date.
So the first tag is `sdk-v0.1.0rc2`, and `0.1.0rc1` stays the name of what `9997e1f` contains.

## Preconditions

1. This branch is reviewed and merged into the default branch.
2. `npm run check` passes on the merge commit.
3. The SDK's own tests pass on Python 3.9 to 3.14 (`cd sdk/python && pytest`).
4. ~~The owner has decided the SDK's licence.~~ Done: Apache-2.0, `sdk/python/` only
   ([legal-licence-privacy-terms.md](legal-licence-privacy-terms.md)).
5. ~~Someone has run the tutorial once on Windows (PowerShell) and once on macOS.~~ **Waived by the
   owner on 2026-12-05.** 0.1.0rc2 is released without a Windows or macOS run: the tutorial and the
   example were executed on Linux only (bash). The Windows PowerShell and macOS commands are written
   to the platforms' documented behaviour but have not been run on those platforms. The tutorial and
   the CHANGELOG say so.

## Creating it (for the owner; not done)

```bash
git fetch origin
git tag -a sdk-v0.1.0rc2 <merge-commit-sha> -m "Solace Python SDK 0.1.0rc2 (experimental, invite-only beta)"
git push origin sdk-v0.1.0rc2
scripts/check-sdk-release.sh sdk-v0.1.0rc2
```

`scripts/check-sdk-release.sh <ref>` checks, from a clean temporary directory and over the network,
exactly what a reader does:

1. downloads the three example files from `raw.githubusercontent.com` at that ref;
2. installs `requirements.txt` into a fresh virtual environment;
3. checks that the installed version matches `sdkRelease.ts`;
4. runs the agent without a key and expects the documented message and exit code 1.

It accepts any ref, so the same check can run against a commit before the tag exists.

Recommended alongside: the tag ruleset in [Tag protection](#tag-protection-for-sdk-v-proposal-a-repository-setting-needs-approval),
created before the first tag.

## After the tag exists

- Remove the two "proposed, not created yet" notes: the availability table in
  `docs/tutorials/python-sdk.md`, and the note under **Install** in `sdk/python/README.md`.
- Never move or delete a published tag. A fix ships as a new version: bump `_version.py` and
  `SDK_VERSION`, then tag the next version (`sdk-v0.1.0rc3`, ...). The tests force every document to
  follow.
- Publishing to PyPI is a separate decision: see below.

## PyPI and the `Private :: Do Not Upload` classifier

`sdk/python/pyproject.toml` lists the classifier `Private :: Do Not Upload`. PyPI's classifier page
states: "To prevent a package from being uploaded to PyPI, use the special Private :: Do Not Upload
classifier. PyPI will always reject packages with classifiers beginning with Private ::." (checked
2026-12-05). It only blocks uploads to PyPI: installing from the git tag, building, and every other
use are unaffected. The built metadata carries it (`Classifier: Private :: Do Not Upload`), and
`src/lib/ingest/sdkRelease.test.ts` fails if it is removed.

**It stays for every git-tag release, including `sdk-v0.1.0rc2`.** It is removed only when all of
these hold:

1. The owner has approved publishing to PyPI, for a specific version.
2. The PyPI project exists and belongs to the owner. On 2026-12-05 no project named `solace-sdk` existed
   on PyPI (`/pypi/solace-sdk/json` answered 404); that does not reserve the name.
3. Publishing is set up without long-lived secrets in the repository, preferably PyPI Trusted
   Publishing from a GitHub Actions workflow (a new workflow, which itself needs approval).
4. The licence is in place (done: Apache-2.0) and the README reads correctly on PyPI.

Then the removal happens **in the commit that becomes that PyPI version**, together with the version
it will carry: remove the classifier, update the "Not published to PyPI" notes and this test, run the
checks, tag, and upload exactly the sdist and wheel built from the tag. A version uploaded to PyPI can
never be uploaded again, even after deletion, so a mistake costs a version number. Never remove the
classifier on a branch that is not about to be published, and never "temporarily" to test an upload
(use TestPyPI from a separate build instead).

## Tag protection for `sdk-v*` (proposal; a repository setting, needs approval)

A published tag must never move: pip installs, raw download URLs and every tutorial reader resolve it,
and a moved tag would silently change what they get. The repository is public, so GitHub rulesets are
available on the free plan.

Proposed ruleset (GitHub: **Settings → Rules → Rulesets → New tag ruleset**):

| Setting | Value |
| --- | --- |
| Name | `sdk release tags` |
| Enforcement | Active |
| Target | Tags matching `refs/tags/sdk-v*` |
| Rules | **Restrict updates** (no moving), **Restrict deletions**, **Block force pushes** |
| Creation | Optionally **Restrict creations** with the owner on the bypass list, so only the owner can create `sdk-v*` tags |
| Bypass list | The owner only (or empty, so not even the owner can move a published tag) |

Equivalent API call, for the owner to run (not run here):

```bash
gh api -X POST repos/SolaceHQ/solace/rulesets --input - <<'JSON'
{"name": "sdk release tags", "target": "tag", "enforcement": "active",
 "conditions": {"ref_name": {"include": ["refs/tags/sdk-v*"], "exclude": []}},
 "rules": [{"type": "update"}, {"type": "deletion"}, {"type": "non_fast_forward"}]}
JSON
```

Create it before the first tag, then check it: `gh api repos/SolaceHQ/solace/rulesets`. A fix is
always a new tag; if a published tag is ever wrong, publish the next version and say so in the
CHANGELOG, rather than moving the tag.
