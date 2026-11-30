import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "./index";

const g = globalThis as unknown as { __solaceDb?: unknown };
let root: string | null = null;

afterEach(() => {
  g.__solaceDb = undefined;
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("on-disk development database", () => {
  it("opens when the parent directory does not exist yet (fresh checkout: no .data/)", async () => {
    root = mkdtempSync(join(tmpdir(), "solace-db-"));
    const dir = join(root, "missing-parent", "pglite");
    vi.stubEnv("SOLACE_DB", "");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("SOLACE_DB_DIR", dir);
    g.__solaceDb = undefined;
    const d = await db();
    expect(await d.query<{ x: number }>("SELECT 1 AS x")).toEqual([{ x: 1 }]);
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_1', 'h1', now() + interval '1 day')");
    expect(existsSync(dir)).toBe(true);
    // Data survives reopening the same directory (workspaces persist across server restarts).
    await (d as unknown as { close?: () => Promise<void> }).close?.();
    g.__solaceDb = undefined;
    expect(await (await db()).query("SELECT id FROM workspaces")).toEqual([{ id: "ws_1" }]);
  }, 60_000);
});
