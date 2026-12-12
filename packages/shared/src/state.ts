// The projection: folding operations into "what the event looks like right now".
// applyOp is PURE and DETERMINISTIC. Every server and every browser runs this same function on
// the same ops in the same order, which is why they all end up with the same state.
import { hlcMillis } from "./hlc";
import { wouldCreateCycle } from "./graph";
import type { Op, TaskFields } from "./ops";

export interface Task extends TaskFields {
  id: string;
  domainId: string;
  createdAt: number;
  /** First time it moved to in_progress. */
  startedAt: number | null;
  completedAt: number | null;
  /** Last time a finished task was un-finished: downstream tasks start waiting again here. */
  reopenedAt: number | null;
  /** A tombstone, not a removal: late edits can be recognised as "this was deleted". */
  deleted: boolean;
  /** HLC of the last write to each field. This is what makes last-writer-wins per field work. */
  clocks: { [K in keyof TaskFields]: string };
}

export interface Handoff {
  fromTaskId: string; // must finish first
  toTaskId: string; // waits for it
  active: boolean;
  addedAt: number;
  clock: string;
}

export interface EventState {
  /** Highest seq applied. "I have everything up to here." */
  seq: number;
  closedAt: number | null;
  tasks: Record<string, Task>;
  handoffs: Record<string, Handoff>;
}

export const emptyState = (): EventState => ({ seq: 0, closedAt: null, tasks: {}, handoffs: {} });
export const handoffKey = (from: string, to: string) => `${from}>${to}`;

export const liveTasks = (state: EventState): Task[] =>
  Object.values(state.tasks).filter((t) => !t.deleted);

/** A handoff counts only while it's active and both ends still exist. */
export const liveHandoffs = (state: EventState): Handoff[] =>
  Object.values(state.handoffs).filter(
    (h) =>
      h.active &&
      state.tasks[h.fromTaskId]?.deleted === false &&
      state.tasks[h.toTaskId]?.deleted === false,
  );

/** Business rules. Returns why the op isn't allowed in this state, or null if it's fine. */
export function checkOp(state: EventState, op: Op): string | null {
  if (state.closedAt !== null) return "This event is closed";
  const missing = (id: string) => {
    const task = state.tasks[id];
    return !task ? "That task doesn't exist" : task.deleted ? "That task was deleted" : null;
  };
  switch (op.type) {
    case "task.create":
      return state.tasks[op.payload.taskId] ? "That task already exists" : null;
    case "task.update":
    case "task.delete":
      return missing(op.payload.taskId);
    case "handoff.add": {
      const { fromTaskId, toTaskId } = op.payload;
      return (
        missing(fromTaskId) ??
        missing(toTaskId) ??
        (wouldCreateCycle(state, fromTaskId, toTaskId)
          ? "That handoff would make the tasks wait on each other in a loop"
          : null)
      );
    }
    case "handoff.remove":
    case "event.close":
      return null;
  }
}

export function applyOp(state: EventState, op: Op & { seq?: number }): EventState {
  const at = hlcMillis(op.hlc);
  const next: EventState = { ...state, seq: op.seq ?? state.seq };

  switch (op.type) {
    case "task.create": {
      const { taskId, ...fields } = op.payload;
      const task: Task = {
        ...fields,
        id: taskId,
        status: "todo",
        createdAt: at,
        startedAt: null,
        completedAt: null,
        reopenedAt: null,
        deleted: false,
        clocks: {
          title: op.hlc,
          description: op.hlc,
          ownerId: op.hlc,
          dueDate: op.hlc,
          plannedDays: op.hlc,
          status: op.hlc,
        },
      };
      next.tasks = { ...state.tasks, [taskId]: task };
      return next;
    }
    case "task.update": {
      const task = state.tasks[op.payload.taskId];
      if (!task) return next;
      const updated: Task = { ...task, clocks: { ...task.clocks } };
      for (const key of Object.keys(op.payload.fields) as (keyof TaskFields)[]) {
        // LAST WRITER WINS, per field. An offline edit made at 10:00 that arrives at 10:30 must
        // not overwrite an edit made at 10:15, even though it arrived (and got its seq) later.
        // Different fields never conflict: your title edit and my due-date edit both survive.
        if (op.hlc <= task.clocks[key]) continue;
        updated.clocks[key] = op.hlc;
        if (key === "status") setStatus(updated, op.payload.fields.status!, at);
        else Object.assign(updated, { [key]: op.payload.fields[key] });
      }
      next.tasks = { ...state.tasks, [task.id]: updated };
      return next;
    }
    case "task.delete": {
      const task = state.tasks[op.payload.taskId];
      if (task) next.tasks = { ...state.tasks, [task.id]: { ...task, deleted: true } };
      return next;
    }
    case "handoff.add":
    case "handoff.remove": {
      const { fromTaskId, toTaskId } = op.payload;
      const key = handoffKey(fromTaskId, toTaskId);
      const existing = state.handoffs[key];
      const active = op.type === "handoff.add";
      if (existing && op.hlc <= existing.clock) return next;
      if (!existing && !active) return next;
      const addedAt = active && !existing?.active ? at : (existing?.addedAt ?? at);
      next.handoffs = {
        ...state.handoffs,
        [key]: { fromTaskId, toTaskId, active, addedAt, clock: op.hlc },
      };
      return next;
    }
    case "event.close":
      next.closedAt = at;
      return next;
  }
}

function setStatus(task: Task, status: TaskFields["status"], at: number): void {
  if (status === task.status) return;
  if (status === "done") {
    task.completedAt = at;
  } else {
    if (task.status === "done") task.reopenedAt = at;
    task.completedAt = null;
  }
  if (status === "in_progress") task.startedAt ??= at;
  task.status = status;
}

export const replay = (state: EventState, ops: Iterable<Op & { seq?: number }>): EventState => {
  for (const op of ops) state = applyOp(state, op);
  return state;
};
