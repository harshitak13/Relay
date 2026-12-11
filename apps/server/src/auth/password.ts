import bcrypt from "bcryptjs";

// bcrypt's "cost" is log2 of the number of rounds: 12 => 4096 rounds, about 100-300ms per hash.
// Slowness is the POINT: if the users table leaks, an attacker can only test a few
// guesses per second per password instead of billions (as with a fast hash like SHA-256).
// Each hash also embeds a random salt, so two users with the same password get different
// hashes and precomputed "rainbow tables" are useless.
export const DEFAULT_BCRYPT_COST = 12;

export function hashPassword(password: string, cost = DEFAULT_BCRYPT_COST): Promise<string> {
  return bcrypt.hash(password, cost);
}

let dummyHash: Promise<string> | undefined;

/**
 * Checks a password against a stored hash. `hash` is null when the user doesn't exist
 * or has no password (a future passkey-only account).
 *
 * Why hash a dummy in that case instead of returning false right away? Timing.
 * "No such user" would answer in ~1ms while "wrong password" takes ~200ms, so an
 * attacker could tell which emails are registered just by timing the login endpoint
 * (user enumeration). Doing the same expensive work either way hides the difference.
 */
export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (hash === null) {
    dummyHash ??= hashPassword("timing-equalizer");
    await bcrypt.compare(password, await dummyHash);
    return false;
  }
  return bcrypt.compare(password, hash);
}
