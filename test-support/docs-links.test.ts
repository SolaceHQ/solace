import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Relative links in the developer documentation resolve to files in this repository, and their
 * #anchors to headings, the way GitHub renders them. Relative links work on any branch the files are
 * merged into, including the default branch; absolute links to this repository are pinned to the
 * release tag (src/lib/ingest/sdkRelease.test.ts).
 */
const root = process.cwd();

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : markdownFiles(p);
    return name.endsWith(".md") ? [p] : [];
  });
}

const FILES = [
  ...markdownFiles(join(root, "docs/tutorials")),
  ...markdownFiles(join(root, "docs/proposals")),
  ...markdownFiles(join(root, "docs/internal")),
  join(root, "sdk/python/README.md"),
  ...markdownFiles(join(root, "sdk/python/examples")),
];

/** Markdown outside fenced code blocks. */
const prose = (md: string) => md.replace(/^```[\s\S]*?^```/gm, "");

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens, duplicates numbered. */
function anchors(md: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const m of prose(md).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1]
      .replace(/`/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

describe("documentation links", () => {
  it("covers the tutorial, the SDK README and the example", () => {
    const rel = FILES.map((f) => relative(root, f));
    expect(rel).toEqual(expect.arrayContaining(["docs/tutorials/python-sdk.md", "docs/tutorials/python-sdk-video.md", "sdk/python/README.md", "sdk/python/examples/trip_planner/README.md"]));
  });

  for (const file of FILES) {
    it(`relative links in ${relative(root, file)} resolve`, () => {
      const md = readFileSync(file, "utf8");
      const broken: string[] = [];
      for (const m of prose(md).matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = m[1];
        if (/^[a-z]+:/i.test(href)) continue; // https:, mailto:
        const [path, anchor] = href.split("#");
        const target = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
        if (!target.startsWith(root) || !existsSync(target)) {
          broken.push(`${href} (no such file)`);
          continue;
        }
        if (anchor && target.endsWith(".md") && !anchors(readFileSync(target, "utf8")).has(anchor)) broken.push(`${href} (no such heading)`);
      }
      expect(broken).toEqual([]);
    });
  }
});
