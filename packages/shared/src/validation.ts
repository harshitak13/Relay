import type { RegisterRequest } from "./auth";

export const PASSWORD_MIN_LENGTH = 8;
// bcrypt only looks at the first 72 BYTES of a password. Anything longer is silently
// ignored, so we reject it instead of pretending it matters.
export const PASSWORD_MAX_BYTES = 72;
export const NAME_MAX_LENGTH = 80;

/** Field name -> human-readable error. Empty object = valid. */
export type ValidationErrors = Partial<Record<keyof RegisterRequest, string>>;

/**
 * Used in TWO places: apps/web (instant feedback) and apps/server (the real security
 * boundary, since anyone can skip the UI and call the API with curl).
 */
export function validateRegistration(input: RegisterRequest): ValidationErrors {
  const errors: ValidationErrors = {};
  const email = input.email.trim();
  const name = input.name.trim();

  // Deliberately simple: only sending an email can prove an address is real.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    errors.email = "Enter a valid email address";
  }
  if (!name) errors.name = "Enter your name";
  else if (name.length > NAME_MAX_LENGTH) {
    errors.name = `Name must be at most ${NAME_MAX_LENGTH} characters`;
  }
  if (input.password.length < PASSWORD_MIN_LENGTH) {
    errors.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  } else if (new TextEncoder().encode(input.password).length > PASSWORD_MAX_BYTES) {
    errors.password = "Password is too long";
  }
  return errors;
}
