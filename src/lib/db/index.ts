import "server-only";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { SCHEMA } from "./schema";

/**
 * Database access. One SQL dialect (Postgres) everywhere:
 *  - DATABASE_URL set: a hosted Postgres (e.g. Neon free tier) through `pg`.
 *  - otherwise: an embedded Postgres (PGlite, WebAssembly) for local development and tests,
 *    in memory (SOLACE_DB=memory) or in a local directory (.data/workspaces; the pre-launch account schema used .data/pglite, which is no longer read).
 * On Vercel, without DATABASE_URL, workspaces would live on a disposable disk, so it refuses to start.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /**
   * Run `fn` in one transaction on one connection: committed when `fn` resolves, rolled back when it
   * throws (the error is rethrown). Every statement of the unit must go through `tx`: on the embedded
   * database a transaction holds the only connection, so a `db().query()` inside `fn` would wait for
   * the transaction it is part of.
   */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export class DatabaseNotConfigured extends Error {
  constructor() {
    super("No database is configured. Set DATABASE_URL to a Postgres connection string.");
    this.name = "DatabaseNotConfigured";
  }
}

const g = globalThis as unknown as { __solaceDb?: Promise<Db>; __solaceDbClose?: () => Promise<void> };

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: 5, ssl: /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: true } });
    g.__solaceDbClose = () => pool.end();
    const db: Db = {
      query: async (sql, params = []) => (await pool.query(sql, params as unknown[])).rows,
      transaction: async (fn) => {
        const client = await pool.connect();
        let broken: Error | undefined;
        try {
          await client.query("BEGIN");
          const out = await fn({ query: async (sql, params = []) => (await client.query(sql, params as unknown[])).rows });
          await client.query("COMMIT");
          return out;
        } catch (e) {
          // A failed ROLLBACK means the connection is in an unknown state: destroy it instead of reusing it.
          await client.query("ROLLBACK").catch((re: unknown) => {
            broken = re instanceof Error ? re : new Error("rollback failed");
          });
          throw e;
        } finally {
          client.release(broken);
        }
      },
    };
    await migrate(db);
    return db;
  }
  if (process.env.VERCEL === "1") throw new DatabaseNotConfigured();
  const { PGlite } = await import("@electric-sql/pglite");
  let pg: InstanceType<typeof PGlite>;
  if (process.env.SOLACE_DB === "memory") pg = new PGlite();
  else {
    // PGlite creates only the last directory of the path, so create its parents (e.g. .data/) first.
    // turbopackIgnore: this path is only known at runtime and only used in local development
    // (on Vercel the function throws above). Without the hint, Turbopack's file tracing cannot
    // scope it and copies the whole project (sources, tests, cassettes, docs) into every server
    // function that touches the database.
    const dir = resolve(/* turbopackIgnore: true */ process.env.SOLACE_DB_DIR || ".data/workspaces");
    mkdirSync(dirname(dir), { recursive: true });
    pg = new PGlite(dir);
  }
  const db: Db = {
    query: async (sql, params = []) => (await pg.query(sql, params as unknown[])).rows as never,
    // PGlite has one connection: other queries wait until the transaction ends (see Db.transaction).
    transaction: (fn) => pg.transaction((t) => fn({ query: async (sql, params = []) => (await t.query(sql, params as unknown[])).rows as never })),
  };
  await migrate(db);
  return db;
}

/**
 * Serialise a unit of work per name (e.g. per workspace) until the end of the current transaction.
 * A transaction-scoped advisory lock: released on COMMIT or ROLLBACK, never leaked, and compatible
 * with transaction-mode connection poolers. Two different names can hash to the same lock; that only
 * serialises more than necessary, never less.
 */
export async function lockFor(tx: Queryable, name: string): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [name]);
}

async function migrate(db: Db) {
  for (const statement of SCHEMA) await db.query(statement);
}

export function db(): Promise<Db> {
  g.__solaceDb ??= open().catch((e) => {
    g.__solaceDb = undefined;
    throw e;
  });
  return g.__solaceDb;
}

/** Test hook: close the hosted-Postgres pool (if any) and forget the connection. */
export async function closeDbForTests() {
  const close = g.__solaceDbClose;
  g.__solaceDb = undefined;
  g.__solaceDbClose = undefined;
  if (close) await close();
}

/** Test hook: start from an empty in-memory database. */
export async function resetDbForTests() {
  if (process.env.SOLACE_DB !== "memory") throw new Error("resetDbForTests needs SOLACE_DB=memory");
  g.__solaceDb = undefined;
}
