import { encodeHlc } from "./hlc";
import type { OpBody, StoredOp, TaskFields } from "./ops";
import { emptyState, replay, type EventState } from "./state";

export const DAY = 86_400_000;
export const T0 = Date.parse("2026-01-01T00:00:00Z");
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const USER = uuid(900);
export const OTHER = uuid(901);

/** Builds a log by hand: log.at(day).do(op) */
export class TestLog {
  ops: StoredOp[] = [];
  add(day: number, body: OpBody, actorId = USER): StoredOp {
    const seq = this.ops.length + 1;
    const hlc = encodeHlc(T0 + day * DAY, 0, "test");
    const op: StoredOp = { ...body, opId: uuid(5000 + seq), eventId: uuid(1), actorId, hlc, seq };
    this.ops.push(op);
    return op;
  }
  task(id: number, extra: Partial<TaskFields> & { day?: number; domainId?: string } = {}) {
    const { day = 0, domainId = uuid(800), ...fields } = extra;
    return this.add(day, {
      type: "task.create",
      payload: {
        taskId: uuid(id),
        domainId,
        title: `Task ${id}`,
        description: "",
        ownerId: null,
        dueDate: null,
        plannedDays: 1,
        ...fields,
      },
    });
  }
  update(day: number, id: number, fields: Partial<TaskFields>, actorId = USER) {
    return this.add(day, { type: "task.update", payload: { taskId: uuid(id), fields } }, actorId);
  }
  link(day: number, from: number, to: number) {
    return this.add(day, {
      type: "handoff.add",
      payload: { fromTaskId: uuid(from), toTaskId: uuid(to) },
    });
  }
  get state(): EventState {
    return replay(emptyState(), this.ops);
  }
}
