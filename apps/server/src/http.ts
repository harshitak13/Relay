// Small helpers for request handlers.
import type { Request } from "express";
import { isUuid } from "@relay/shared";

/** Throw this anywhere in a handler; app.ts turns it into a JSON response. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "Not found");

/** A uuid from the URL. Anything else can't exist, so it's a 404 and never reaches Postgres. */
export function idParam(req: Request, name = "id"): string {
  const value = req.params[name];
  if (!isUuid(value)) throw notFound();
  return value;
}

export const body = (req: Request): Record<string, unknown> =>
  typeof req.body === "object" && req.body !== null ? (req.body as Record<string, unknown>) : {};

export function textField(req: Request, name: string, maxLength = 80): string {
  const value = body(req)[name];
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new HttpError(400, `${name} is required`);
  if (text.length > maxLength) throw new HttpError(400, `${name} is too long`);
  return text;
}

export function booleanField(req: Request, name: string): boolean {
  const value = body(req)[name];
  if (typeof value !== "boolean") throw new HttpError(400, `${name} must be true or false`);
  return value;
}
