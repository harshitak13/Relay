import { describe, expect, it } from "vitest";
import { buildFacts, factsToLines, numbersAreGrounded } from "./facts";
import { buildPlaybook, cloneOps, playbookToLessons } from "./playbook";
import { emptyState, replay } from "./state";
import { DAY, OTHER, T0, TestLog, USER, uuid } from "./test-helpers";

const names = {
  users: { [USER]: "Me", [OTHER]: "Riya" },
  domains: { [uuid(800)]: "Design", [uuid(801)]: "Content" },
};

describe("catch me up", () => {
  it("reports the net change by others, and what it means for me", () => {
    const log = new TestLog();
    log.task(1, { domainId: uuid(801) });
    log.task(2, { ownerId: USER, title: "Poster design" });
    log.link(0, 1, 2);
    const before = log.state;
    const away = [
      log.update(1, 1, { status: "done" }, OTHER),
      log.update(1, 1, { status: "in_progress" }, OTHER),
      log.update(2, 1, { status: "done" }, OTHER),
      log.update(2, 2, { dueDate: "2026-02-01" }, OTHER),
      log.update(2, 2, { description: "from my phone" }, USER),
    ];
    const me = { userId: USER, domainIds: [uuid(800)] };
    const facts = buildFacts({ eventName: "E", before, ops: away, me, names, now: T0 + 3 * DAY });
    expect(facts).toMatchObject({
      changeCount: 4,
      people: ["Riya"],
      completed: { count: 1, tasks: [{ title: "Task 1", by: "Riya" }] },
      yourTurn: { count: 1, titles: ["Poster design"] },
      dateChanges: { count: 1 },
      yourBlockedTasks: { count: 0 },
    });
    expect(factsToLines(facts)[0]).toContain("Your turn: “Poster design”");
    expect(factsToLines(facts).length).toBeLessThanOrEqual(3);
  });

  it("catches numbers that aren't in the facts", () => {
    expect(numbersAreGrounded("3 tasks done, 1.5 days late", { a: 3, b: [1.5] })).toBe(true);
    expect(numbersAreGrounded("5 tasks done", { a: 3 })).toBe(false);
  });
});

describe("playbook", () => {
  const log = new TestLog();
  log.task(1, { domainId: uuid(801), plannedDays: 2, dueDate: "2026-01-03", title: "Copy" });
  log.task(2, { plannedDays: 3, dueDate: "2026-01-10", title: "Design" });
  log.link(0, 1, 2);
  log.update(1, 1, { status: "in_progress" });
  log.update(2, 1, { dueDate: "2026-01-04" });
  log.update(6, 1, { status: "done" }); // took 5 days instead of 2, and late
  log.update(8, 2, { status: "done" }); // never pressed start: counts from when it was ready
  log.add(9, { type: "event.close", payload: {} });
  const playbook = buildPlaybook({
    eventName: "SellFiesta",
    eventDate: "2026-01-12",
    state: replay(emptyState(), log.ops),
    ops: log.ops,
    names,
  });

  it("compares plan and reality", () => {
    expect(playbook.domains).toEqual([
      { name: "Content", finished: 1, total: 1, plannedDays: 2, actualDays: 5, late: 1 },
      { name: "Design", finished: 1, total: 1, plannedDays: 3, actualDays: 2, late: 0 },
    ]);
    expect(playbook.bottlenecks).toEqual([
      { title: "Copy", domain: "Content", daysOthersWaited: 6, blockedTasks: 1 },
    ]);
    expect(playbook.lateHandoffs).toEqual([{ from: "Content", to: "Design", late: 1, total: 1 }]);
    expect(playbook.rescheduled).toEqual([{ title: "Copy", times: 1 }]);
    const lessons = playbookToLessons(playbook);
    expect(lessons[0]).toContain("Copy");
    expect(numbersAreGrounded(lessons.join(" "), playbook)).toBe(true);
  });

  it("clones into a new year with shifted dates and realistic durations", () => {
    let n = 100;
    const ops = cloneOps(playbook, "2027-01-12", () => uuid(n++));
    expect(ops).toHaveLength(3);
    expect(ops[0]).toMatchObject({
      type: "task.create",
      payload: { title: "Copy", plannedDays: 5, dueDate: "2027-01-04", ownerId: null },
    });
    expect(ops[2]).toEqual({
      type: "handoff.add",
      payload: { fromTaskId: uuid(100), toTaskId: uuid(101) },
    });
  });
});
