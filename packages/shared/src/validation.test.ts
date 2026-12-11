import { describe, expect, it } from "vitest";
import { validateRegistration } from "./validation";

const valid = { email: "riya@ecell.in", name: "Riya", password: "correct-horse" };

// YOUR TURN: remove `.skip` once you've implemented validateRegistration.
describe.skip("validateRegistration", () => {
  it("accepts a valid registration", () => {
    expect(validateRegistration(valid)).toEqual({});
  });

  it("rejects a malformed email", () => {
    expect(validateRegistration({ ...valid, email: "riya@" }).email).toBeDefined();
  });

  it("rejects a blank name", () => {
    expect(validateRegistration({ ...valid, name: "   " }).name).toBeDefined();
  });

  it("rejects a short password", () => {
    expect(validateRegistration({ ...valid, password: "short" }).password).toBeDefined();
  });

  it("measures the password limit in bytes, not characters", () => {
    // 40 characters, but each "é" is 2 bytes in UTF-8 -> 80 bytes, over bcrypt's 72.
    const password = "é".repeat(40);
    expect(password.length).toBe(40);
    expect(validateRegistration({ ...valid, password }).password).toBeDefined();
  });

  it("reports every invalid field at once", () => {
    const errors = validateRegistration({ email: "", name: "", password: "" });
    expect(Object.keys(errors).sort()).toEqual(["email", "name", "password"]);
  });
});
