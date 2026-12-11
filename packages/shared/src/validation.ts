import type { RegisterRequest } from "./auth";

export const PASSWORD_MIN_LENGTH = 8;
// bcrypt only looks at the first 72 BYTES of a password. Anything longer is silently
// ignored, so we reject it instead of pretending it matters.
export const PASSWORD_MAX_BYTES = 72;
export const NAME_MAX_LENGTH = 80;

/** Field name -> human-readable error. Empty object = valid. */
export type ValidationErrors = Partial<Record<keyof RegisterRequest, string>>;

/**
 * Validates a registration form. Used in TWO places:
 *   - apps/web, to show errors instantly while typing (nice UX)
 *   - apps/server, before touching the database (the real security boundary;
 *     never trust the client, anyone can call the API with curl)
 * Writing it once in the shared package guarantees both sides apply the same rules.
 *
 * ─── YOUR TURN (Phase 0 exercise) ───────────────────────────────────────────
 * Implement the rules below, then remove `.skip` in validation.test.ts and run
 * `npm test -w @relay/shared`.
 *
 *   email:    required; after trimming, must look like something@something.tld
 *             (a simple regex is fine; real verification = sending an email)
 *   name:     required after trimming; at most NAME_MAX_LENGTH characters
 *   password: at least PASSWORD_MIN_LENGTH characters;
 *             at most PASSWORD_MAX_BYTES *bytes* (not characters!)
 *
 * Hint: "é" is 1 character but 2 bytes in UTF-8, and an emoji is 4 bytes.
 *       `new TextEncoder().encode(str).length` gives you the byte length.
 *       Only set a key on the errors object when that field is invalid.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function validateRegistration(input: RegisterRequest): ValidationErrors {
  const errors: ValidationErrors = {};
  void input; // remove this line once you use `input`
  return errors;
}
