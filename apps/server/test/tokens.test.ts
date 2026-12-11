import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "../src/auth/tokens";

const SECRET = "test-secret-that-is-at-least-32-characters-long";
const payload = { sub: "user-1", sid: "session-1" };

afterEach(() => {
  vi.useRealTimers();
});

describe("access tokens (JWT)", () => {
  it("round-trips a payload", () => {
    const token = signAccessToken(payload, SECRET);
    expect(verifyAccessToken(token, SECRET)).toEqual(payload);
  });

  it("rejects a token signed with a different secret", () => {
    const token = signAccessToken(payload, "another-secret-that-is-also-32-characters!!");
    expect(verifyAccessToken(token, SECRET)).toBeNull();
  });

  it("rejects a token whose payload was tampered with", () => {
    const [header, , signature] = signAccessToken(payload, SECRET).split(".");
    const forgedBody = Buffer.from(JSON.stringify({ sub: "admin", sid: "x" })).toString(
      "base64url",
    );
    expect(verifyAccessToken(`${header}.${forgedBody}.${signature}`, SECRET)).toBeNull();
  });

  it('rejects an unsigned token ("alg": "none" attack)', () => {
    const unsigned = jwt.sign({ sid: "x" }, "", { algorithm: "none", subject: "admin" });
    expect(verifyAccessToken(unsigned, SECRET)).toBeNull();
  });

  it("expires after its TTL", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const token = signAccessToken(payload, SECRET, 60);

    vi.setSystemTime(new Date("2026-01-01T00:00:59Z"));
    expect(verifyAccessToken(token, SECRET)).toEqual(payload);

    vi.setSystemTime(new Date("2026-01-01T00:01:01Z"));
    expect(verifyAccessToken(token, SECRET)).toBeNull();
  });

  it("returns null for garbage instead of throwing", () => {
    expect(verifyAccessToken("not-a-jwt", SECRET)).toBeNull();
  });
});

describe("refresh tokens", () => {
  it("are random and unique", () => {
    const tokens = new Set(Array.from({ length: 100 }, generateRefreshToken));
    expect(tokens.size).toBe(100);
  });

  it("hash deterministically, so the DB lookup by hash works", () => {
    const token = generateRefreshToken();
    expect(hashRefreshToken(token)).toBe(hashRefreshToken(token));
    expect(hashRefreshToken(token)).not.toContain(token);
  });
});
