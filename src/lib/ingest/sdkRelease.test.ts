import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE_FILES, EXAMPLE_RAW_BASE, SDK_INSTALL_COMMAND, SDK_PIP_REQUIREMENT, SDK_TAG, SDK_VERSION, TUTORIAL_URL } from "./sdkRelease";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const SDK_README = "sdk/python/README.md";
const GUIDE = "docs/tutorials/python-sdk.md";
const VIDEO = "docs/tutorials/python-sdk-video.md";
const EXAMPLE_README = "sdk/python/examples/trip_planner/README.md";
const REQUIREMENTS = "sdk/python/examples/trip_planner/requirements.txt";
const SDK_PAGE = "src/app/app/sdk/page.tsx";
const DOCS = [SDK_README, GUIDE, VIDEO, EXAMPLE_README, REQUIREMENTS, SDK_PAGE];

describe("one install story everywhere (src/lib/ingest/sdkRelease.ts)", () => {
  it("the version is the SDK's own", () => {
    expect(read("sdk/python/src/solace_sdk/_version.py")).toContain(`__version__ = "${SDK_VERSION}"`);
    expect(SDK_TAG).toBe(`sdk-v${SDK_VERSION}`);
  });

  it("requirements.txt pins the SDK to the release tag", () => {
    const lines = read(REQUIREMENTS).split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(lines).toEqual([SDK_PIP_REQUIREMENT]);
  });

  it("the SDK README and the tutorial show the same install command", () => {
    expect(read(SDK_README)).toContain(SDK_INSTALL_COMMAND);
    expect(read(GUIDE)).toContain(SDK_INSTALL_COMMAND);
  });

  it("the SDK page builds its quickstart from the shared constants", () => {
    const page = read(SDK_PAGE);
    expect(page).toContain("${SDK_INSTALL_COMMAND}");
    expect(page).toContain("TUTORIAL_URL");
    expect(page).not.toMatch(/pip install \.\/sdk\/python\s+#/);
    expect(TUTORIAL_URL).toBe(`https://github.com/SolaceHQ/solace/blob/${SDK_TAG}/docs/tutorials/python-sdk.md`);
  });

  it("no document pins the SDK or the example to anything but the release tag", () => {
    for (const doc of DOCS) {
      const text = read(doc);
      for (const m of text.matchAll(/git\+https:\/\/github\.com\/SolaceHQ\/solace\.git@([^#"\s]+)/g)) expect([doc, m[1]]).toEqual([doc, SDK_TAG]);
      for (const m of text.matchAll(/raw\.githubusercontent\.com\/SolaceHQ\/solace\/([^/\s"]+)\//g)) expect([doc, m[1]]).toEqual([doc, SDK_TAG]);
      for (const m of text.matchAll(/github\.com\/SolaceHQ\/solace\/(?:blob|tree)\/([^/\s"]+)\//g)) expect([doc, m[1]]).toEqual([doc, SDK_TAG]);
    }
  });

  it("the download commands fetch every example file, and those files exist", () => {
    for (const f of EXAMPLE_FILES) expect(existsSync(join(root, "sdk/python/examples/trip_planner", f)), f).toBe(true);
    expect(EXAMPLE_RAW_BASE).toBe(`https://raw.githubusercontent.com/SolaceHQ/solace/${SDK_TAG}/sdk/python/examples/trip_planner`);
    for (const doc of [GUIDE, EXAMPLE_README]) {
      const text = read(doc);
      expect(text).toContain(`BASE=${EXAMPLE_RAW_BASE}`); // bash
      expect(text).toContain(`$base = "${EXAMPLE_RAW_BASE}"`); // PowerShell
      expect(text).toContain(`for f in ${EXAMPLE_FILES.join(" ")}; do curl -fsSLO "$BASE/$f"; done`);
      expect(text).toContain(`foreach ($f in ${EXAMPLE_FILES.map((f) => `"${f}"`).join(", ")}) { Invoke-WebRequest "$base/$f" -OutFile $f }`);
    }
  });

  it("every tutorial step that has a Unix command also has a PowerShell one", () => {
    for (const doc of [GUIDE, EXAMPLE_README]) {
      const text = read(doc);
      const bash = (text.match(/```bash\n/g) ?? []).length;
      const ps = (text.match(/```powershell\n/g) ?? []).length;
      expect(ps, doc).toBeGreaterThan(0);
      // The guide's one extra bash block is the shell-independent pip command; the rest come in pairs.
      expect(bash - ps, doc).toBeLessThanOrEqual(doc === GUIDE ? 3 : 0);
    }
  });

  it("every document names the current version and tag, and only those", () => {
    for (const doc of [...DOCS, "docs/internal/python-sdk-video-production.md"]) {
      const text = read(doc);
      for (const m of text.matchAll(/\bsdk-v[0-9][^\s`"'#/)]*/g)) expect([doc, m[0]]).toEqual([doc, SDK_TAG]);
      for (const m of text.matchAll(/\b0\.[0-9]+\.[0-9]+(?:(?:a|b|rc)[0-9]+)?\b/g)) expect([doc, m[0]]).toEqual([doc, SDK_VERSION]);
    }
    // The CHANGELOG's newest section is this version.
    expect(read("sdk/python/CHANGELOG.md").match(/^## (.+)$/m)?.[1]).toBe(SDK_VERSION);
  });

  it("the package keeps PyPI's Do Not Upload guard until a PyPI release is approved", () => {
    // See docs/proposals/sdk-release-tag.md, "PyPI and the Private :: Do Not Upload classifier".
    expect(read("sdk/python/pyproject.toml")).toMatch(/^\s*"Private :: Do Not Upload",$/m);
  });

  it("no document promises a faster flush than the server allows", () => {
    for (const doc of [...DOCS, "sdk/python/examples/trip_planner/agent.py"]) {
      expect(read(doc), doc).not.toMatch(/flush_interval\s*=\s*[0-9.]+/);
      expect(read(doc), doc).not.toMatch(/every second/i);
    }
  });
});
