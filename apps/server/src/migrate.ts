// Tiny migration runner: applies migrations/NNN_name.sql files in order, each exactly once.
//
// Why not just run a schema.sql on startup? Because once real data exists you can't
// drop and recreate tables. Migrations are an ordered, append-only list of changes,
// and the schema_migrations table records which ones this database has already applied.
// (Notice the idea: an append-only log + a pointer to "how far I've applied it".
//  That's the same idea as the operation log and lastSeenSeq in Phase 4.)

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, db } from "./db";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

// Any fixed number works; it just has to be the same for every process running migrations.
const MIGRATION_LOCK_ID = 727_001;

export async function migrate(): Promise<string[]> {
  const client = await db().connect();
  try {
    // Phase 7 runs 3 server instances. If they all start at once and all run migrations,
    // two of them could apply 002_x.sql at the same time. A Postgres *advisory lock* is a
    // named mutex held by one connection: the others block here until it's released.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      // One transaction per migration: either the whole file applies and is recorded,
      // or nothing does. Postgres (unlike MySQL) can roll back CREATE TABLE.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]);
    client.release();
  }
}

// Run directly: `npm run migrate`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then((applied) => {
      console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
