# Publishing the Python SDK to PyPI: what is prepared and what remains

Status on 2026-12-05: **prepared, not published.** `pip install solace-sdk` does not work yet. The SDK is
installed from the `sdk-v0.1.0rc2` git tag (see `src/lib/ingest/sdkRelease.ts`).

## Verified

- `sdk-v0.1.0rc2` builds a wheel and an sdist with `python -m build`; `twine check` passes on both.
- The SDK's tests (95) pass against the installed wheel on Python 3.9 and 3.14 (Linux).
- Installing from the tag works, and the tutorial agent delivers to production (24 of 24 events).
- The name `solace-sdk` is free on PyPI (`https://pypi.org/pypi/solace-sdk/json` answers 404 on
  2026-12-05). It is not reserved: whoever uploads first gets it.

## Prepared in the repository (on main after merge; not in the rc2 tag)

| Item | Where |
| --- | --- |
| `authors`, `Documentation`, `Source`, `Changelog` and `Issues` URLs | `sdk/python/pyproject.toml` |
| README links made absolute (pinned to the release tag), so they work on the PyPI page | `sdk/python/README.md`; the drift test keeps them pinned to `SDK_TAG` |
| Trusted-publishing workflow: manual dispatch only, builds the given tag, checks tag = version, refuses while the upload guard is present, runs `twine check --strict` and the tests on the built wheel, then publishes with OpenID Connect (no stored token) to TestPyPI or PyPI | `.github/workflows/sdk-publish.yml` |

## Remaining actions, in order

1. **Owner: create the PyPI side** (free). On https://pypi.org and https://test.pypi.org, sign in with
   the account that should own the project (two-factor authentication is required), open
   *Your projects → Publishing → Add a new pending publisher*, and enter: project `solace-sdk`, owner
   `SolaceHQ`, repository `solace`, workflow `sdk-publish.yml`, environment `pypi` (on test.pypi.org:
   `testpypi`). This also reserves the name.
2. **Owner: create the GitHub environments** `pypi` and `testpypi` (repository *Settings →
   Environments*). Add yourself as a required reviewer on `pypi`, so a real upload needs a click.
3. **Decide the version.** Recommended: `0.1.0rc3` on TestPyPI and then PyPI. A pre-release is only
   installed with `pip install --pre solace-sdk` or an exact pin; `0.1.0` would be what plain
   `pip install solace-sdk` picks.
4. **Release commit** (one commit, then the protected tag):
   - set `src/solace_sdk/_version.py` and `SDK_VERSION` in `src/lib/ingest/sdkRelease.ts` to the new
     version, and add its `CHANGELOG.md` section;
   - remove the `"Private :: Do Not Upload"` classifier from `pyproject.toml`, and change the test
     `the package keeps PyPI's Do Not Upload guard` in `sdkRelease.test.ts` into its opposite;
   - update the `INGEST_NOT_ENABLED` message in `src/solace_sdk/_transport.py` (it still says "invite-only
     SDK beta … ask the Solace team"; it should point to the SDK page) and its test in `test_delivery.py`;
   - update the module docstring in `src/solace_sdk/__init__.py` ("invite-only beta");
   - switch the install command in `sdkRelease.ts` to `pip install solace-sdk==<version>` (and update
     the README, the tutorial and the example's `requirements.txt`, which the drift test checks);
   - run `npm run check` and `scripts/test-sdk-matrix.sh`, then create the tag `sdk-v<version>`.
5. **Publish to TestPyPI**: *Actions → Publish Python SDK → Run workflow*, tag `sdk-v<version>`, target
   `testpypi`. Then install it in a clean virtual environment:
   `pip install -i https://test.pypi.org/simple/ solace-sdk==<version>` and run the tutorial agent.
6. **Publish to PyPI**: run the workflow again with target `pypi` and approve the environment.
7. **Test on Windows and macOS** (not yet done for any version): the tutorial, start to finish.

Steps 1 and 2 need the owner's accounts; nothing in the repository can do them. No step costs money.
