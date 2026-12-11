import { Router } from "express";
import {
  validateRegistration,
  type ApiError,
  type AuthResponse,
  type LoginRequest,
  type RegisterRequest,
} from "@relay/shared";
import { createUser, findUserByEmail, findUserById, toPublicUser } from "../users";
import { requireAuth } from "./middleware";
import { hashPassword, verifyPassword } from "./password";
import { endSession, issueSession } from "./sessions";

export const authRouter = Router();

/** TypeScript types vanish at runtime: check that the JSON body really has string fields. */
function stringFields<K extends string>(body: unknown, keys: K[]): Record<K, string> | null {
  if (typeof body !== "object" || body === null) return null;
  const out = {} as Record<K, string>;
  for (const key of keys) {
    const value = (body as Record<string, unknown>)[key];
    if (typeof value !== "string") return null;
    out[key] = value;
  }
  return out;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

authRouter.post("/register", async (req, res) => {
  const body = stringFields<keyof RegisterRequest>(req.body, ["email", "name", "password"]);
  if (!body) {
    res.status(400).json({ error: "email, name and password are required" } satisfies ApiError);
    return;
  }
  const input = {
    email: normalizeEmail(body.email),
    name: body.name.trim(),
    password: body.password,
  };

  const fields = validateRegistration(input);
  if (Object.keys(fields).length > 0) {
    res.status(400).json({ error: "Invalid registration", fields } satisfies ApiError);
    return;
  }

  const user = await createUser({
    email: input.email,
    name: input.name,
    passwordHash: await hashPassword(input.password),
  });
  if (!user) {
    res.status(409).json({
      error: "Email is already registered",
      fields: { email: "Email is already registered" },
    } satisfies ApiError);
    return;
  }

  await issueSession(res, user.id);
  res.status(201).json({ user: toPublicUser(user) } satisfies AuthResponse);
});

authRouter.post("/login", async (req, res) => {
  const body = stringFields<keyof LoginRequest>(req.body, ["email", "password"]);
  if (!body) {
    res.status(400).json({ error: "email and password are required" } satisfies ApiError);
    return;
  }

  const user = await findUserByEmail(normalizeEmail(body.email));
  // verifyPassword runs bcrypt even when the user doesn't exist (see password.ts), and the
  // error message is identical either way, so the response never reveals which emails exist.
  const ok = await verifyPassword(body.password, user?.password_hash ?? null);
  if (!user || !ok) {
    res.status(401).json({ error: "Invalid email or password" } satisfies ApiError);
    return;
  }

  await issueSession(res, user.id);
  res.json({ user: toPublicUser(user) } satisfies AuthResponse);
});

authRouter.post("/logout", async (req, res) => {
  await endSession(req, res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const user = await findUserById(req.auth!.sub);
  if (!user) {
    // Valid token, but the account was deleted since it was issued.
    res.status(401).json({ error: "Not signed in" } satisfies ApiError);
    return;
  }
  res.json({ user: toPublicUser(user) } satisfies AuthResponse);
});
