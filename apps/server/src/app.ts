import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler } from "express";
import type { ApiError } from "@relay/shared";
import { authRouter } from "./auth/routes";
import { db } from "./db";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", async (_req, res) => {
    await db().query("SELECT 1");
    res.json({ ok: true });
  });

  app.use("/auth", authRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" } satisfies ApiError);
  });

  // Express 5 forwards errors thrown in async handlers here automatically.
  const onError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    if ((err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ error: "Malformed JSON body" } satisfies ApiError);
      return;
    }
    console.error(err);
    // Never send internal error details to clients: they can leak SQL, paths, etc.
    res.status(500).json({ error: "Internal server error" } satisfies ApiError);
  };
  app.use(onError);

  return app;
}
