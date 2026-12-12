// Tasks and handoffs form a DAG (directed acyclic graph). Everything on the Stuck Map comes
// from these functions.
import { liveHandoffs, liveTasks, type EventState, type Task } from "./state";

type Adjacency = Map<string, string[]>;

function adjacency(state: EventState, direction: "down" | "up"): Adjacency {
  const map: Adjacency = new Map(liveTasks(state).map((t) => [t.id, []]));
  for (const { fromTaskId, toTaskId } of liveHandoffs(state)) {
    const [a, b] = direction === "down" ? [fromTaskId, toTaskId] : [toTaskId, fromTaskId];
    map.get(a)!.push(b);
  }
  return map;
}

/**
 * Adding from -> to makes a loop exactly when `from` is already reachable from `to`.
 * So: search downstream from `to` and see whether we bump into `from`. O(tasks + handoffs).
 */
export function wouldCreateCycle(state: EventState, from: string, to: string): boolean {
  const down = adjacency(state, "down");
  const stack = [to];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === from) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    stack.push(...(down.get(id) ?? []));
  }
  return false;
}

/** Kahn's algorithm: repeatedly take a task nothing is waiting for. Null if there's a cycle. */
export function topologicalOrder(state: EventState): string[] | null {
  const down = adjacency(state, "down");
  const incoming = new Map([...down.keys()].map((id) => [id, 0]));
  for (const targets of down.values()) {
    for (const id of targets) incoming.set(id, incoming.get(id)! + 1);
  }
  const order = [...incoming].filter(([, n]) => n === 0).map(([id]) => id);
  for (let i = 0; i < order.length; i++) {
    for (const id of down.get(order[i]!)!) {
      const left = incoming.get(id)! - 1;
      incoming.set(id, left);
      if (left === 0) order.push(id);
    }
  }
  return order.length === down.size ? order : null;
}

export interface CriticalPath {
  taskIds: string[];
  days: number;
}

/**
 * The longest chain of REMAINING work: it decides the earliest the event can be ready.
 * Longest path is NP-hard on general graphs, but on a DAG it's one pass in topological order:
 * best(task) = its own days + the best of everything it waits for. Finished tasks cost 0.
 */
export function criticalPath(state: EventState): CriticalPath {
  const order = topologicalOrder(state) ?? [];
  const up = adjacency(state, "up");
  const best = new Map<string, { days: number; previous: string | null }>();
  let end: string | null = null;

  for (const id of order) {
    const task = state.tasks[id]!;
    let days = 0;
    let previous: string | null = null;
    for (const p of up.get(id)!) {
      if (best.get(p)!.days > days) {
        days = best.get(p)!.days;
        previous = p;
      }
    }
    days += task.status === "done" ? 0 : task.plannedDays;
    best.set(id, { days, previous });
    if (days > (end ? best.get(end)!.days : 0)) end = id;
  }

  const taskIds: string[] = [];
  const total = end ? best.get(end)!.days : 0;
  for (let id = end; id; id = best.get(id)!.previous) {
    if (state.tasks[id]!.status !== "done") taskIds.unshift(id);
  }
  return { taskIds, days: total };
}

export interface BlockInfo {
  /** Unfinished tasks directly upstream. */
  waitingOn: string[];
  /** Follow the chain back: the unfinished tasks that someone could actually work on NOW. */
  rootBlockers: string[];
  since: number;
}

/** Info for every unfinished task that is waiting for at least one unfinished task. */
export function blockedTasks(state: EventState): Map<string, BlockInfo> {
  const up = adjacency(state, "up");
  const unfinished = (id: string) => state.tasks[id]!.status !== "done";
  const result = new Map<string, BlockInfo>();

  for (const task of liveTasks(state)) {
    if (task.status === "done") continue;
    const waitingOn = up.get(task.id)!.filter(unfinished);
    if (waitingOn.length === 0) continue;

    const roots = new Set<string>();
    const visited = new Set<string>();
    const stack = [...waitingOn];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const upstream = up.get(id)!.filter(unfinished);
      if (upstream.length === 0) roots.add(id);
      stack.push(...upstream);
    }
    const since = Math.min(
      ...waitingOn.map((id) =>
        Math.max(
          task.createdAt,
          state.handoffs[`${id}>${task.id}`]!.addedAt,
          state.tasks[id]!.reopenedAt ?? 0,
        ),
      ),
    );
    result.set(task.id, { waitingOn, rootBlockers: [...roots], since });
  }
  return result;
}

/** "Your turn": not started, had something to wait for, and all of it is finished. */
export function readyTasks(state: EventState): Task[] {
  const up = adjacency(state, "up");
  return liveTasks(state).filter(
    (t) =>
      t.status === "todo" &&
      up.get(t.id)!.length > 0 &&
      up.get(t.id)!.every((id) => state.tasks[id]!.status === "done"),
  );
}

/** Column for each task on the map: one more than the deepest task it waits for. */
export function taskDepths(state: EventState): Map<string, number> {
  const up = adjacency(state, "up");
  const depths = new Map<string, number>();
  for (const id of topologicalOrder(state) ?? []) {
    depths.set(id, Math.max(-1, ...up.get(id)!.map((p) => depths.get(p)!)) + 1);
  }
  return depths;
}
