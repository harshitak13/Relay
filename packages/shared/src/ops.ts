// Every change to an event is an OPERATION. The append-only list of operations is the source
// of truth; the task list on screen is just the result of replaying them (event sourcing).
import { isHlc } from "./hlc";

export const TASK_STATUSES = ["todo", "in_progress", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Fields that can be edited independently. Conflicts are resolved per FIELD, not per task. */
export interface TaskFields {
  title: string;
  description: string;
  ownerId: string | null;
  dueDate: string | null; // YYYY-MM-DD
  plannedDays: number;
  status: TaskStatus;
}

export type OpBody =
  | {
      type: "task.create";
      payload: { taskId: string; domainId: string } & Omit<TaskFields, "status">;
    }
  | { type: "task.update"; payload: { taskId: string; fields: Partial<TaskFields> } }
  | { type: "task.delete"; payload: { taskId: string } }
  | { type: "handoff.add"; payload: { fromTaskId: string; toTaskId: string } }
  | { type: "handoff.remove"; payload: { fromTaskId: string; toTaskId: string } }
  | { type: "event.close"; payload: Record<string, never> };

/** What a client sends. The server never trusts an actorId from the client. */
export type ClientOp = OpBody & { opId: string; eventId: string; hlc: string };
export type Op = ClientOp & { actorId: string };
/** An op that is in the log: the owning server has given it its place in the order. */
export type StoredOp = Op & { seq: number };

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export function isDateString(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const date = new Date(`${v}T00:00:00Z`);
  // Round-trip rejects impossible dates such as 2026-02-31.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v;
}

const fieldValid: { [K in keyof TaskFields]: (v: unknown) => boolean } = {
  title: (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 200,
  description: (v) => typeof v === "string" && v.length <= 5000,
  ownerId: (v) => v === null || isUuid(v),
  dueDate: (v) => v === null || isDateString(v),
  plannedDays: (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 365,
  status: (v) => TASK_STATUSES.includes(v as TaskStatus),
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Validates untrusted JSON. Builds a NEW object from known fields instead of passing the input
 * through, so unexpected extra keys can never reach the permanent log.
 */
export function parseClientOp(raw: unknown): Parsed<ClientOp> {
  const fail = (error: string) => ({ ok: false, error }) as const;
  if (!isObject(raw) || !isObject(raw.payload)) return fail("Malformed operation");
  const { opId, eventId, hlc, type, payload } = raw;
  if (!isUuid(opId) || !isUuid(eventId) || !isHlc(hlc)) return fail("Malformed operation ids");
  const base = { opId, eventId, hlc };

  switch (type) {
    case "task.create": {
      const { taskId, domainId } = payload;
      if (!isUuid(taskId) || !isUuid(domainId)) return fail("Malformed task ids");
      for (const key of ["title", "description", "ownerId", "dueDate", "plannedDays"] as const) {
        if (!fieldValid[key](payload[key])) return fail(`Invalid ${key}`);
      }
      const p = payload as unknown as Omit<TaskFields, "status">;
      return {
        ok: true,
        value: {
          ...base,
          type,
          payload: {
            taskId,
            domainId,
            title: p.title.trim(),
            description: p.description,
            ownerId: p.ownerId,
            dueDate: p.dueDate,
            plannedDays: p.plannedDays,
          },
        },
      };
    }
    case "task.update": {
      const { taskId, fields } = payload;
      if (!isUuid(taskId) || !isObject(fields)) return fail("Malformed update");
      const clean: Json = {};
      for (const [key, value] of Object.entries(fields)) {
        if (!Object.hasOwn(fieldValid, key)) return fail(`Unknown field ${key}`);
        if (!fieldValid[key as keyof TaskFields](value)) return fail(`Invalid ${key}`);
        clean[key] = value;
      }
      if (Object.keys(clean).length === 0) return fail("Empty update");
      return {
        ok: true,
        value: { ...base, type, payload: { taskId, fields: clean as Partial<TaskFields> } },
      };
    }
    case "task.delete":
      if (!isUuid(payload.taskId)) return fail("Malformed task id");
      return { ok: true, value: { ...base, type, payload: { taskId: payload.taskId } } };
    case "handoff.add":
    case "handoff.remove": {
      const { fromTaskId, toTaskId } = payload;
      if (!isUuid(fromTaskId) || !isUuid(toTaskId)) return fail("Malformed handoff");
      return { ok: true, value: { ...base, type, payload: { fromTaskId, toTaskId } } };
    }
    case "event.close":
      return { ok: true, value: { ...base, type, payload: {} } };
    default:
      return fail("Unknown operation type");
  }
}
