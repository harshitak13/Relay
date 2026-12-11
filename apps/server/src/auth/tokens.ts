import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import type { AccessTokenPayload } from "@relay/shared";

// Two kinds of token, because one token can't be both cheap to check AND revocable:
//
//  ACCESS token: a JWT, valid 15 minutes. The server checks it with only the secret
//    (verify the signature, check expiry): no database lookup. That's what "stateless"
//    means. The catch: you can't un-sign a JWT, so a stolen one keeps working until it
//    expires. Keeping it short-lived limits that damage.
//
//  REFRESH token: a random string, valid 30 days, whose hash is stored in the sessions
//    table. Checking it costs a DB query, but deleting/revoking the row kills it
//    immediately. That's how logout works.
//
// The server uses the refresh token only when the access token has expired (~every 15min),
// so most requests stay database-free.

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export function signAccessToken(
  payload: AccessTokenPayload,
  secret: string,
  ttlSeconds = ACCESS_TOKEN_TTL_SECONDS,
): string {
  return jwt.sign({ sid: payload.sid }, secret, {
    subject: payload.sub,
    expiresIn: ttlSeconds,
    algorithm: "HS256",
  });
}

/** Returns the payload if the token is genuine and unexpired, otherwise null. Never throws. */
export function verifyAccessToken(token: string, secret: string): AccessTokenPayload | null {
  try {
    // Pin the algorithm. Otherwise a forged token could claim `"alg": "none"` (no signature)
    // or switch algorithms, a classic JWT vulnerability.
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof decoded === "string" || typeof decoded.sub !== "string") return null;
    if (typeof decoded.sid !== "string") return null;
    return { sub: decoded.sub, sid: decoded.sid };
  } catch {
    // Expired, bad signature, malformed... the caller only needs "not valid".
    return null;
  }
}

/** 256 bits of randomness: unguessable, so it doesn't need a slow hash like passwords do. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * We store only this hash in the database. A fast hash (SHA-256) is fine here, unlike for
 * passwords, because the input is random: there's nothing to brute-force or look up.
 */
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
