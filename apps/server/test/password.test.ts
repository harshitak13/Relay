import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password";

// Cost 4 (the minimum) keeps tests fast; production uses 12.
const COST = 4;

describe("password hashing", () => {
  it("verifies the correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct-horse", COST);
    expect(await verifyPassword("correct-horse", hash)).toBe(true);
    expect(await verifyPassword("wrong-horse", hash)).toBe(false);
  });

  it("never stores the password itself", async () => {
    const hash = await hashPassword("correct-horse", COST);
    expect(hash).not.toContain("correct-horse");
  });

  it("salts: the same password hashes differently each time", async () => {
    const a = await hashPassword("correct-horse", COST);
    const b = await hashPassword("correct-horse", COST);
    expect(a).not.toBe(b);
  });

  it("returns false (not an error) when there is no stored hash", async () => {
    expect(await verifyPassword("anything", null)).toBe(false);
  });
});
