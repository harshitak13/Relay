// THE auth boundary. Everything else in the server asks only two questions:
//   issueSession(res, userId): "this user just proved who they are, log them in"
//   resolveSession(req, res):  "who is making this request?"
// Password login is just one way to reach issueSession. In a later phase, passkey
// (WebAuthn) login becomes a second route that also ends in issueSession, and nothing
// else in the codebase changes.

import type { CookieOptions, Request, Response } from "express";
import type { AccessTokenPayload } from "@relay/shared";
import { config } from "../config";
import { db } from "../db";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "./tokens";

export const ACCESS_COOKIE = "relay_access";
export const REFRESH_COOKIE = "relay_refresh";
const REFRESH_TTL_DAYS = 30;

function cookieOptions(maxAgeMs: number): CookieOptions {
  return {
    // httpOnly: page JavaScript can't read the cookie, so an XSS bug can't steal it.
    httpOnly: true,
    // lax: the browser won't attach it to cross-site POSTs, which blocks CSRF
    // ("evil.com submits a form to our API using your cookies").
    sameSite: "lax",
    // secure: HTTPS only. Off in local dev because localhost is plain HTTP.
    secure: config().secureCookies,
    path: "/",
    maxAge: maxAgeMs,
  };
}

function setAccessCookie(res: Response, payload: AccessTokenPayload): void {
  const token = signAccessToken(payload, config().jwtSecret);
  res.cookie(ACCESS_COOKIE, token, cookieOptions(ACCESS_TOKEN_TTL_SECONDS * 1000));
}

export async function issueSession(res: Response, userId: string): Promise<void> {
  const refreshToken = generateRefreshToken();
  const { rows } = await db().query<{ id: string }>(
    `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))
     RETURNING id`,
    [userId, hashRefreshToken(refreshToken), REFRESH_TTL_DAYS],
  );
  const session = rows[0]!;
  setAccessCookie(res, { sub: userId, sid: session.id });
  res.cookie(REFRESH_COOKIE, refreshToken, cookieOptions(REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000));
}

type Cookies = Record<string, unknown> | undefined;

function cookie(cookies: Cookies, name: string): string | undefined {
  const value = cookies?.[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Who do these cookies belong to? Null if nobody is signed in.
 * Fast path: a valid access token (no DB). Slow path: the access token expired, so look up
 * the refresh token in the DB; `renewed` tells the caller to hand out a fresh access token.
 * Used directly by the WebSocket handshake, which has no Response to set cookies on.
 */
export async function authenticateCookies(
  cookies: Cookies,
): Promise<{ payload: AccessTokenPayload; renewed: boolean } | null> {
  const access = cookie(cookies, ACCESS_COOKIE);
  if (access) {
    const payload = verifyAccessToken(access, config().jwtSecret);
    if (payload) return { payload, renewed: false };
  }

  const refresh = cookie(cookies, REFRESH_COOKIE);
  if (!refresh) return null;

  const { rows } = await db().query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM sessions
     WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashRefreshToken(refresh)],
  );
  const session = rows[0];
  if (!session) return null;
  return { payload: { sub: session.user_id, sid: session.id }, renewed: true };
}

/**
 * Who is making this request? If the access token had expired but the session is still live,
 * quietly sets a fresh access cookie. The browser never notices it was expired.
 */
export async function resolveSession(
  req: Request,
  res: Response,
): Promise<AccessTokenPayload | null> {
  const session = await authenticateCookies(req.cookies as Cookies);
  if (session?.renewed) setAccessCookie(res, session.payload);
  return session?.payload ?? null;
}

/**
 * Which of these sessions have been logged out? A WebSocket is authenticated once, at the
 * start, and can stay open for days, so live connections are re-checked with this.
 */
export async function revokedSessions(sids: string[]): Promise<Set<string>> {
  const { rows } = await db().query<{ id: string }>(
    "SELECT id FROM sessions WHERE id = ANY($1) AND (revoked_at IS NOT NULL OR expires_at <= now())",
    [sids],
  );
  return new Set(rows.map((r) => r.id));
}

/** Logout: revoke the session row (so the refresh token is dead) and clear both cookies. */
export async function endSession(req: Request, res: Response): Promise<void> {
  const refresh = cookie(req.cookies as Cookies, REFRESH_COOKIE);
  const access = cookie(req.cookies as Cookies, ACCESS_COOKIE);
  const sid = access ? verifyAccessToken(access, config().jwtSecret)?.sid : undefined;

  if (refresh || sid) {
    await db().query(
      `UPDATE sessions SET revoked_at = now()
       WHERE revoked_at IS NULL AND (refresh_token_hash = $1 OR id = $2)`,
      [refresh ? hashRefreshToken(refresh) : null, sid ?? null],
    );
  }
  // Note: the access JWT itself stays cryptographically valid until it expires (<=15 min).
  // We delete it from this browser, which is the best a stateless token allows.
  res.clearCookie(ACCESS_COOKIE, { path: "/" });
  res.clearCookie(REFRESH_COOKIE, { path: "/" });
}
