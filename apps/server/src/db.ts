import pg from "pg";
import { config } from "./config";

// A Pool keeps a handful of open connections and lends them out per query.
// Opening a new TCP + auth handshake to Postgres for every request would be slow.
let pool: pg.Pool | undefined;

export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: config().databaseUrl, max: 10 });
  return pool;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
}
