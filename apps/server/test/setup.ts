// Integration tests get their own database and Redis prefix, so they can never touch the data
// you see in the app. Needs `docker compose up -d`.
import { existsSync } from "node:fs";
import pg from "pg";

export async function useTestEnvironment(): Promise<void> {
  const envFile = new URL("../../../.env", import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const url = new URL(process.env.DATABASE_URL ?? "postgres://relay:relay@127.0.0.1:5432/relay");
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS relay_test WITH (FORCE)");
  await admin.query("CREATE DATABASE relay_test");
  await admin.end();
  url.pathname = "/relay_test";

  process.env.DATABASE_URL = url.href;
  process.env.REDIS_URL ??= "redis://127.0.0.1:6379";
  process.env.REDIS_PREFIX = `relay-test-${process.pid}`;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters";
  delete process.env.ANTHROPIC_API_KEY; // never spend money in tests
}
