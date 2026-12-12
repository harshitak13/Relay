import pg from "pg";
import { config } from "./config";

// Postgres `date` -> keep "2026-01-31" as a string. The default turns it into a JS Date at
// LOCAL midnight, which becomes the previous day when converted to UTC in India.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);
// `bigint` arrives as a string because it can exceed 2^53. Our seq numbers never will.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

// A Pool keeps a handful of open connections and lends them out per query.
// Opening a new TCP + auth handshake to Postgres for every request would be slow.
let pool: pg.Pool | undefined;

export function db(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: config().databaseUrl, max: 10 });
    // Without a listener, an idle connection dropping (database restart) crashes the process.
    pool.on("error", (err) => console.error("Idle database connection failed:", err.message));
  }
  return pool;
}

export async function transaction<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
}
