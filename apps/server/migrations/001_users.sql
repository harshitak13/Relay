-- gen_random_uuid() is built into Postgres 13+.
-- UUIDs instead of 1,2,3... ids: they can be generated anywhere (even offline in the
-- browser, which Phase 4 needs for opIds) without asking the database for the next number.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  name          text NOT NULL,
  -- NULLable on purpose: a future passkey-only user has no password at all.
  password_hash text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Emails are stored lowercased by the app; the unique index enforces one account per email
-- even if two registrations race each other (the app-level "does it exist?" check can't).
CREATE UNIQUE INDEX users_email_key ON users (email);

-- One row per login. The refresh-token cookie holds a random secret; we store only its
-- SHA-256 hash, so a leaked database dump can't be used to log in as anyone.
CREATE TABLE sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz
);

CREATE UNIQUE INDEX sessions_refresh_token_hash_key ON sessions (refresh_token_hash);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
