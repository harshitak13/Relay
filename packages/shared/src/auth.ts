/** A user as the API returns it. Never includes the password hash. */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  createdAt: string; // ISO 8601
}

export interface RegisterRequest {
  email: string;
  name: string;
  password: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

/** Body of /auth/register, /auth/login and /auth/me responses. */
export interface AuthResponse {
  user: PublicUser;
}

/** Body of any 4xx/5xx response from the server. */
export interface ApiError {
  error: string;
  /** Field-level messages, e.g. { email: "Email is already registered" }. */
  fields?: Record<string, string>;
}

/**
 * What we put inside the access-token JWT.
 * `sub` (subject) is the standard JWT claim for "who this token is about".
 * `sid` links the token to a row in the sessions table, so logout can revoke it.
 */
export interface AccessTokenPayload {
  sub: string;
  sid: string;
}
