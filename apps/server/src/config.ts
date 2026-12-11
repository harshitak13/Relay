// Read all configuration from environment variables in ONE place, and fail fast
// at startup if something is missing. A server that boots with a missing secret and
// crashes on the first login is much harder to debug than one that refuses to start.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  return value;
}

function loadConfig() {
  const jwtSecret = required("JWT_SECRET");
  if (jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters");
  }
  return {
    databaseUrl: required("DATABASE_URL"),
    jwtSecret,
    port: Number(process.env.SERVER_PORT ?? 4000),
    isProduction: process.env.NODE_ENV === "production",
  };
}

export type Config = ReturnType<typeof loadConfig>;

let cached: Config | undefined;

/** Loaded lazily so unit tests can import modules without a full .env. */
export function config(): Config {
  cached ??= loadConfig();
  return cached;
}
