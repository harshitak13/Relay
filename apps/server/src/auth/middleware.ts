import type { RequestHandler } from "express";
import type { AccessTokenPayload, ApiError } from "@relay/shared";
import { resolveSession } from "./sessions";

// Teach TypeScript that authenticated requests carry `req.auth`.
declare module "express-serve-static-core" {
  interface Request {
    auth?: AccessTokenPayload;
  }
}

/** Put this in front of any route that needs a signed-in user. */
export const requireAuth: RequestHandler = async (req, res, next) => {
  const session = await resolveSession(req, res);
  if (!session) {
    res.status(401).json({ error: "Not signed in" } satisfies ApiError);
    return;
  }
  req.auth = session;
  next();
};
