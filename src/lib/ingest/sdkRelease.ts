/**
 * The one place that says how developers install the Python SDK and download the tutorial example.
 * The SDK page uses these values, and `sdkRelease.test.ts` checks that the SDK README, the tutorial,
 * the example's README and requirements.txt say exactly the same thing, so they cannot drift apart.
 *
 * SDK_TAG is a PROPOSED git tag (docs/proposals/sdk-release-tag.md). It does not exist until the
 * owner approves and creates it. Until then the install command and the download URLs below do not
 * resolve: that is deliberate, because nothing is published before the tag exists.
 */
export const SDK_VERSION = "0.1.0rc2";
export const SDK_TAG = `sdk-v${SDK_VERSION}`;
export const SDK_REPO = "SolaceHQ/solace";

/** A pip requirement line (requirements.txt) pinned to the release tag. */
export const SDK_PIP_REQUIREMENT = `solace-sdk @ git+https://github.com/${SDK_REPO}.git@${SDK_TAG}#subdirectory=sdk/python`;
/** The install command, identical in every shell (Unix shells and PowerShell). */
export const SDK_INSTALL_COMMAND = `pip install "${SDK_PIP_REQUIREMENT}"`;

/** Raw files of the tutorial example at the release tag. */
export const EXAMPLE_RAW_BASE = `https://raw.githubusercontent.com/${SDK_REPO}/${SDK_TAG}/sdk/python/examples/trip_planner`;
export const EXAMPLE_FILES = ["agent.py", "requirements.txt", ".env.example"] as const;
/** The step-by-step tutorial, at the release tag. */
export const TUTORIAL_URL = `https://github.com/${SDK_REPO}/blob/${SDK_TAG}/docs/tutorials/python-sdk.md`;
