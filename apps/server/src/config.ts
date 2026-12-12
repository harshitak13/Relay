// Read all configuration from environment variables in ONE place, and fail fast
// at startup if something is missing. A server that boots with a missing secret and
// crashes on the first login is much harder to debug than one that refuses to start.
import { randomBytes } from "node:crypto";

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
    redisUrl: required("REDIS_URL"),
    /** Prefix for every Redis key and channel, so dev, tests and demos don't mix. */
    redisPrefix: process.env.REDIS_PREFIX ?? "relay",
    jwtSecret,
    port: Number(process.env.SERVER_PORT ?? 4000),
    /** Send cookies over HTTPS only. Must be on in a real deployment. */
    secureCookies: process.env.COOKIE_SECURE
      ? process.env.COOKIE_SECURE === "true"
      : process.env.NODE_ENV === "production",
    /**
     * Who am I in the cluster? Random per process ON PURPOSE: a restarted server must not be
     * mistaken for its previous self, whose in-memory state is gone.
     */
    nodeId: `${process.env.NODE_NAME ?? "node"}-${randomBytes(3).toString("hex")}`,
    /** AI is optional: without a key the app uses plain, rule-based summaries. */
    aiEnabled: Boolean(process.env.ANTHROPIC_API_KEY),
    aiModel: process.env.AI_MODEL ?? "claude-opus-5-5",
  };
}

export type Config = ReturnType<typeof loadConfig>;

let cached: Config | undefined;

/** Loaded lazily so unit tests can import modules without a full .env. */
export function config(): Config {
  cached ??= loadConfig();
  return cached;
}
