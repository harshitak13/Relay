// "Club memory": turn a finished event into a template for the next one. Every number is
// computed here from the log's projection; the AI only writes lessons ABOUT these numbers.
import { plural, toDays, type Names } from "./facts";
import { topologicalOrder } from "./graph";
import type { OpBody, StoredOp } from "./ops";
import { liveHandoffs, type EventState, type Task } from "./state";

const DAY_MS = 86_400_000;
const dateMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

export interface TemplateTask {
  title: string;
  description: string;
  domainId: string;
  /** Realistic duration: what it actually took, if it was finished; otherwise the plan. */
  plannedDays: number;
  /** Due this many days before the event (negative = after it). */
  dueDaysBefore: number | null;
}

export interface Playbook {
  eventName: string;
  eventDate: string;
  template: {
    tasks: TemplateTask[];
    /** Indexes into `tasks`: [upstream, downstream]. */
    handoffs: [number, number][];
  };
  domains: {
    name: string;
    finished: number;
    total: number;
    plannedDays: number;
    actualDays: number;
    late: number;
  }[];
  bottlenecks: { title: string; domain: string; daysOthersWaited: number; blockedTasks: number }[];
  lateHandoffs: { from: string; to: string; late: number; total: number }[];
  rescheduled: { title: string; times: number }[];
}

/** When work on a task could begin: when it was created, or when its last input was finished. */
function readyAt(state: EventState, task: Task): number {
  const inputs = liveHandoffs(state)
    .filter((h) => h.toTaskId === task.id)
    .map((h) => state.tasks[h.fromTaskId]!.completedAt ?? 0);
  return Math.max(task.createdAt, ...inputs);
}

/** Days from starting (or being able to start, if nobody pressed "start") to finishing. */
export function actualDays(state: EventState, task: Task): number | null {
  if (task.completedAt === null) return null;
  const start = task.startedAt ?? Math.min(readyAt(state, task), task.completedAt);
  return toDays(task.completedAt - start);
}

const isLate = (task: Task) =>
  task.dueDate !== null &&
  (task.completedAt === null || task.completedAt >= dateMs(task.dueDate) + DAY_MS);

export function buildPlaybook(input: {
  eventName: string;
  eventDate: string;
  state: EventState;
  ops: StoredOp[];
  names: Names;
}): Playbook {
  const { state, names } = input;
  const closedAt = state.closedAt ?? Date.now();
  const tasks = (topologicalOrder(state) ?? []).map((id) => state.tasks[id]!);
  const index = new Map(tasks.map((t, i) => [t.id, i]));
  const handoffs = liveHandoffs(state);
  const domainName = (id: string) => names.domains[id] ?? "Unknown";
  const round = (n: number) => Math.round(n * 10) / 10;

  const domains = [...new Set(tasks.map((t) => t.domainId))].map((id) => {
    const own = tasks.filter((t) => t.domainId === id);
    const finished = own.filter((t) => t.completedAt !== null);
    return {
      name: domainName(id),
      finished: finished.length,
      total: own.length,
      // Compare like with like: only tasks that have both a plan and a result.
      plannedDays: round(finished.reduce((sum, t) => sum + t.plannedDays, 0)),
      actualDays: round(finished.reduce((sum, t) => sum + actualDays(state, t)!, 0)),
      late: own.filter(isLate).length,
    };
  });

  const waits = new Map<string, { ms: number; count: number }>();
  const pairs = new Map<string, { from: string; to: string; late: number; total: number }>();
  for (const h of handoffs) {
    const up = state.tasks[h.fromTaskId]!;
    const down = state.tasks[h.toTaskId]!;
    const wait = waits.get(up.id) ?? { ms: 0, count: 0 };
    const waitedFrom = Math.max(down.createdAt, h.addedAt);
    wait.ms += Math.max(0, (up.completedAt ?? closedAt) - waitedFrom);
    wait.count++;
    waits.set(up.id, wait);

    const key = `${up.domainId}>${down.domainId}`;
    const pair = pairs.get(key) ?? {
      from: domainName(up.domainId),
      to: domainName(down.domainId),
      late: 0,
      total: 0,
    };
    pair.total++;
    if (isLate(up)) pair.late++;
    pairs.set(key, pair);
  }

  const moves = new Map<string, number>();
  for (const op of input.ops) {
    if (op.type === "task.update" && op.payload.fields.dueDate !== undefined) {
      moves.set(op.payload.taskId, (moves.get(op.payload.taskId) ?? 0) + 1);
    }
  }

  return {
    eventName: input.eventName,
    eventDate: input.eventDate,
    template: {
      tasks: tasks.map((t) => {
        const actual = actualDays(state, t);
        return {
          title: t.title,
          description: t.description,
          domainId: t.domainId,
          // Half-day steps, at least half a day, and within what a task allows.
          plannedDays:
            actual === null
              ? t.plannedDays
              : Math.min(365, Math.max(0.5, Math.round(actual * 2) / 2)),
          dueDaysBefore: t.dueDate
            ? Math.round((dateMs(input.eventDate) - dateMs(t.dueDate)) / DAY_MS)
            : null,
        };
      }),
      handoffs: handoffs.map((h) => [index.get(h.fromTaskId)!, index.get(h.toTaskId)!]),
    },
    domains,
    bottlenecks: [...waits]
      .map(([id, w]) => ({
        title: state.tasks[id]!.title,
        domain: domainName(state.tasks[id]!.domainId),
        daysOthersWaited: toDays(w.ms),
        blockedTasks: w.count,
      }))
      .filter((b) => b.daysOthersWaited > 0)
      .sort((a, b) => b.daysOthersWaited - a.daysOthersWaited)
      .slice(0, 5),
    lateHandoffs: [...pairs.values()].filter((p) => p.late > 0).sort((a, b) => b.late - a.late),
    rescheduled: [...moves]
      .filter(([id]) => index.has(id))
      .map(([id, times]) => ({ title: state.tasks[id]!.title, times }))
      .sort((a, b) => b.times - a.times)
      .slice(0, 5),
  };
}

/** "Start from last year": the ops that recreate the template around a new event date. */
export function cloneOps(playbook: Playbook, eventDate: string, newId: () => string): OpBody[] {
  const ids = playbook.template.tasks.map(() => newId());
  const creates = playbook.template.tasks.map((t, i): OpBody => ({
    type: "task.create",
    payload: {
      taskId: ids[i]!,
      domainId: t.domainId,
      title: t.title,
      description: t.description,
      ownerId: null, // a new batch: last year's people have graduated
      plannedDays: t.plannedDays,
      dueDate:
        t.dueDaysBefore === null
          ? null
          : new Date(dateMs(eventDate) - t.dueDaysBefore * DAY_MS).toISOString().slice(0, 10),
    },
  }));
  const links = playbook.template.handoffs.map(([from, to]): OpBody => ({
    type: "handoff.add",
    payload: { fromTaskId: ids[from]!, toTaskId: ids[to]! },
  }));
  return [...creates, ...links];
}

/** The no-AI lessons: simple rules over the numbers. */
export function playbookToLessons(p: Playbook): string[] {
  const lessons: string[] = [];
  const top = p.bottlenecks[0];
  if (top) {
    lessons.push(
      `Start “${top.title}” (${top.domain}) earlier: other tasks waited ${plural(top.daysOthersWaited, "day")} for it.`,
    );
  }
  const slow = p.domains
    .filter((d) => d.actualDays > d.plannedDays * 1.2)
    .sort((a, b) => b.actualDays - b.plannedDays - (a.actualDays - a.plannedDays))[0];
  if (slow) {
    lessons.push(
      `${slow.name} planned ${plural(slow.plannedDays, "day")} of work but needed ${slow.actualDays}. Give it more room.`,
    );
  }
  const fast = p.domains
    .filter((d) => d.actualDays < d.plannedDays * 0.8)
    .sort((a, b) => a.actualDays - a.plannedDays - (b.actualDays - b.plannedDays))[0];
  if (fast) {
    lessons.push(
      `${fast.name} planned ${plural(fast.plannedDays, "day")} of work and used only ${fast.actualDays}. Its tasks can start later.`,
    );
  }
  const pair = p.lateHandoffs[0];
  if (pair) {
    lessons.push(
      `${pair.from} → ${pair.to} handoffs were late ${pair.late} out of ${pair.total} times.`,
    );
  }
  const moved = p.rescheduled.find((r) => r.times > 1);
  if (moved) lessons.push(`The due date of “${moved.title}” moved ${moved.times} times.`);
  if (!lessons.length) {
    lessons.push(
      p.domains.some((d) => d.finished > 0)
        ? "Everything ran close to plan. Reuse this timeline as it is."
        : "No task was finished, so there is nothing to learn from the timing.",
    );
  }
  return lessons;
}
