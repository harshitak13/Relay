// "Catch me up", step 1: turn the raw ops since someone's last visit into plain FACTS.
// The AI only ever sees this object, never the raw log, so it has nothing to make things up
// from. And if there's no AI, factsToText() below is a perfectly good summary by itself.
import { blockedTasks, readyTasks } from "./graph";
import type { StoredOp } from "./ops";
import { applyOp, liveHandoffs, type EventState } from "./state";

const DAY_MS = 86_400_000;
export const toDays = (ms: number) => Math.round((Math.max(0, ms) / DAY_MS) * 10) / 10;

export interface Names {
  users: Record<string, string>;
  domains: Record<string, string>;
}

export interface CatchUpFacts {
  eventName: string;
  changeCount: number;
  people: string[];
  completed: { count: number; tasks: { title: string; by: string }[] };
  created: { count: number; titles: string[] };
  deleted: { count: number; titles: string[] };
  dateChanges: {
    count: number;
    tasks: { title: string; from: string | null; to: string | null }[];
  };
  assignedToYou: { count: number; titles: string[] };
  /** Became unblocked while you were away, in a task you own or one of your domains. */
  yourTurn: { count: number; titles: string[] };
  yourBlockedTasks: {
    count: number;
    tasks: { title: string; waitingOn: string; domain: string; days: number }[];
  };
  newHandoffs: number;
  eventClosed: boolean;
}

const MAX_LISTED = 8; // keeps the prompt small; `count` still carries the true total

export function buildFacts(input: {
  eventName: string;
  before: EventState;
  ops: StoredOp[];
  me: { userId: string; domainIds: string[] };
  names: Names;
  now: number;
}): CatchUpFacts {
  const { before, ops, me, names, now } = input;
  let after = before;
  const people = new Set<string>();
  const lastActor = new Map<string, string>(); // taskId -> who last changed its status
  let changeCount = 0;

  for (const op of ops) {
    after = applyOp(after, op);
    if (op.type === "task.update" && op.payload.fields.status) {
      lastActor.set(op.payload.taskId, op.actorId);
    }
    // Your own edits (e.g. from your phone) aren't news to you.
    if (op.actorId === me.userId) continue;
    changeCount++;
    people.add(names.users[op.actorId] ?? "A former member");
  }

  // Compare BEFORE and AFTER instead of listing every op: a task that was finished, reopened
  // and finished again is one completed task, not three facts.
  const tasks = Object.values(after.tasks);
  const live = tasks.filter((t) => !t.deleted);
  const old = (id: string) => before.tasks[id];
  const mine = (t: { ownerId: string | null; domainId: string }) =>
    t.ownerId === me.userId || (t.ownerId === null && me.domainIds.includes(t.domainId));

  const completed = live.filter(
    (t) => t.status === "done" && old(t.id)?.status !== "done" && lastActor.get(t.id) !== me.userId,
  );
  const created = live.filter((t) => !old(t.id));
  const deleted = tasks.filter((t) => t.deleted && old(t.id)?.deleted === false);
  const moved = live.filter((t) => old(t.id) && old(t.id)!.dueDate !== t.dueDate);
  const assigned = live.filter((t) => t.ownerId === me.userId && old(t.id)?.ownerId !== me.userId);
  const readyBefore = new Set(readyTasks(before).map((t) => t.id));
  const ready = readyTasks(after).filter((t) => mine(t) && !readyBefore.has(t.id));
  const blocked = [...blockedTasks(after)].filter(([id]) => mine(after.tasks[id]!));
  const handoffsBefore = new Set(liveHandoffs(before).map((h) => `${h.fromTaskId}${h.toTaskId}`));

  const titles = (list: { title: string }[]) => ({
    count: list.length,
    titles: list.slice(0, MAX_LISTED).map((t) => t.title),
  });

  return {
    eventName: input.eventName,
    changeCount,
    people: [...people],
    completed: {
      count: completed.length,
      tasks: completed.slice(0, MAX_LISTED).map((t) => ({
        title: t.title,
        by: names.users[lastActor.get(t.id) ?? ""] ?? "A former member",
      })),
    },
    created: titles(created),
    deleted: titles(deleted),
    dateChanges: {
      count: moved.length,
      tasks: moved
        .slice(0, MAX_LISTED)
        .map((t) => ({ title: t.title, from: old(t.id)!.dueDate, to: t.dueDate })),
    },
    assignedToYou: titles(assigned),
    yourTurn: titles(ready),
    yourBlockedTasks: {
      count: blocked.length,
      tasks: blocked.slice(0, MAX_LISTED).map(([id, info]) => {
        const root = after.tasks[info.rootBlockers[0] ?? info.waitingOn[0]!]!;
        return {
          title: after.tasks[id]!.title,
          waitingOn: root.title,
          domain: names.domains[root.domainId] ?? "another domain",
          days: toDays(now - info.since),
        };
      }),
    },
    newHandoffs: liveHandoffs(after).filter(
      (h) => !handoffsBefore.has(`${h.fromTaskId}${h.toTaskId}`),
    ).length,
    eventClosed: after.closedAt !== null && before.closedAt === null,
  };
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const list = (titles: string[], count: number) =>
  titles
    .slice(0, 3)
    .map((t) => `“${t}”`)
    .join(", ") + (count > 3 ? ` and ${count - 3} more` : "");

/** The no-AI summary: at most three lines, most important first. */
export function factsToLines(f: CatchUpFacts): string[] {
  const lines: string[] = [];
  if (f.eventClosed) lines.push("This event has been closed. Its playbook is ready to reuse.");
  if (f.yourTurn.count) lines.push(`Your turn: ${list(f.yourTurn.titles, f.yourTurn.count)}.`);
  if (f.assignedToYou.count) {
    lines.push(`Assigned to you: ${list(f.assignedToYou.titles, f.assignedToYou.count)}.`);
  }
  const blocked = f.yourBlockedTasks.tasks[0];
  if (blocked) {
    lines.push(
      `“${blocked.title}” is waiting on “${blocked.waitingOn}” (${blocked.domain}), ${plural(blocked.days, "day")} so far.`,
    );
  }
  const counts = [
    f.completed.count && `${plural(f.completed.count, "task")} completed`,
    f.created.count && `${f.created.count} added`,
    f.deleted.count && `${f.deleted.count} deleted`,
    f.dateChanges.count && `${plural(f.dateChanges.count, "due date")} moved`,
    f.newHandoffs && `${plural(f.newHandoffs, "new handoff")}`,
  ].filter(Boolean);
  if (counts.length)
    lines.push(`${counts.join(", ")} by ${f.people.slice(0, 3).join(", ") || "you"}.`);
  if (!lines.length)
    lines.push(`${plural(f.changeCount, "small edit")} by ${f.people.join(", ")}.`);
  return lines.slice(0, 3);
}

/**
 * Grounding check: every number in the AI's text must appear in the data we gave it.
 * Cheap, and it catches the most damaging kind of hallucination ("5 tasks finished" when it
 * was 3). If it fails, we throw the AI text away and use the plain version.
 */
export function numbersAreGrounded(text: string, facts: unknown): boolean {
  const numbers = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const allowed = new Set(numbers(JSON.stringify(facts)));
  return numbers(text).every((n) => allowed.has(n));
}
