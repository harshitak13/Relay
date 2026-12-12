import { describe, expect, it } from "vitest";
import {
  blockedTasks,
  criticalPath,
  readyTasks,
  taskDepths,
  topologicalOrder,
  wouldCreateCycle,
} from "./graph";
import { DAY, T0, TestLog, uuid } from "./test-helpers";

/** copy(1) -> design(2) -> marketing(3),  venue(4) -> marketing(3) */
function sample() {
  const log = new TestLog();
  log.task(1, { plannedDays: 2 });
  log.task(2, { plannedDays: 3 });
  log.task(3, { plannedDays: 1 });
  log.task(4, { plannedDays: 4 });
  log.link(1, 1, 2);
  log.link(1, 2, 3);
  log.link(1, 4, 3);
  return log;
}

describe("graph", () => {
  it("detects direct, indirect and self cycles", () => {
    const { state } = sample();
    expect(wouldCreateCycle(state, uuid(2), uuid(1))).toBe(true);
    expect(wouldCreateCycle(state, uuid(3), uuid(1))).toBe(true);
    expect(wouldCreateCycle(state, uuid(1), uuid(1))).toBe(true);
    expect(wouldCreateCycle(state, uuid(1), uuid(3))).toBe(false);
  });

  it("orders every task after the tasks it waits for", () => {
    const order = topologicalOrder(sample().state)!;
    expect(order.indexOf(uuid(1))).toBeLessThan(order.indexOf(uuid(2)));
    expect(order.indexOf(uuid(2))).toBeLessThan(order.indexOf(uuid(3)));
    expect(order.indexOf(uuid(4))).toBeLessThan(order.indexOf(uuid(3)));
    expect(taskDepths(sample().state).get(uuid(3))).toBe(2);
  });

  it("finds the critical path, and recomputes it as work finishes", () => {
    const log = sample();
    expect(criticalPath(log.state)).toEqual({ taskIds: [uuid(1), uuid(2), uuid(3)], days: 6 });
    log.update(2, 1, { status: "done" });
    log.update(3, 2, { status: "done" });
    expect(criticalPath(log.state)).toEqual({ taskIds: [uuid(4), uuid(3)], days: 5 });
  });

  it("knows who is blocked, by whom, since when, and who can actually act", () => {
    const blocked = blockedTasks(sample().state);
    expect([...blocked.keys()].sort()).toEqual([uuid(2), uuid(3)]);
    const marketing = blocked.get(uuid(3))!;
    expect(marketing.waitingOn.sort()).toEqual([uuid(2), uuid(4)]);
    expect(marketing.rootBlockers.sort()).toEqual([uuid(1), uuid(4)]);
    expect(marketing.since).toBe(T0 + DAY);
  });

  it("says 'your turn' when the last input is done, and blocks again if it's reopened", () => {
    const log = sample();
    expect(readyTasks(log.state)).toEqual([]);
    log.update(3, 1, { status: "done" });
    expect(readyTasks(log.state).map((t) => t.id)).toEqual([uuid(2)]);
    log.update(5, 1, { status: "in_progress" });
    expect(readyTasks(log.state)).toEqual([]);
    expect(blockedTasks(log.state).get(uuid(2))!.since).toBe(T0 + 5 * DAY);
  });

  it("ignores deleted tasks", () => {
    const log = sample();
    log.add(2, { type: "task.delete", payload: { taskId: uuid(1) } });
    expect(blockedTasks(log.state).has(uuid(2))).toBe(false);
    expect(topologicalOrder(log.state)).toHaveLength(3);
  });
});
