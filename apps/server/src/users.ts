import { DatabaseError } from "pg";
import type { PublicUser } from "@relay/shared";
import { db } from "./db";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  created_at: Date;
}

/** The only way a user leaves the server: drops password_hash, renames to camelCase. */
export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, name: row.name, createdAt: row.created_at.toISOString() };
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const { rows } = await db().query<UserRow>("SELECT * FROM users WHERE email = $1", [email]);
  return rows[0] ?? null;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const { rows } = await db().query<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/** Returns null if the email is already taken. */
export async function createUser(input: {
  email: string;
  name: string;
  passwordHash: string;
}): Promise<UserRow | null> {
  try {
    const { rows } = await db().query<UserRow>(
      `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING *`,
      [input.email, input.name, input.passwordHash],
    );
    return rows[0]!;
  } catch (err) {
    // 23505 = unique_violation. We rely on the unique index rather than a "SELECT first,
    // then INSERT" check: two simultaneous sign-ups could both pass the SELECT, but only
    // one can win the INSERT. The database is the only place that can make this atomic.
    if (err instanceof DatabaseError && err.code === "23505") return null;
    throw err;
  }
}
