import { describe, expect, it } from "vitest";
import { checkAccess } from "./access";
import { encodeHlc } from "./hlc";
import { parseClientOp } from "./ops";
import { applyOp, checkOp, emptyState, replay } from "./state";
import { T0, TestLog, USER, uuid } from "./test-helpers";

describe("projection", () => {
  it("rebuilds the same state from a snapshot + the rest as from the whole log", () => {
    const log = new TestLog();
    log.task(1);
    log.task(2);
    log.link(1, 1, 2);
    log.update(2, 1, { status: "done" });
    log.update(3, 2, { title: "Renamed" });
    const snapshot = JSON.parse(JSON.stringify(replay(emptyState(), log.ops.slice(0, 3))));
    expect(replay(snapshot, log.ops.slice(3))).toEqual(log.state);
    expect(log.state.seq).toBe(5);
  });

  it("last writer wins by HLC, not by arrival order", () => {
    const log = new TestLog();
    log.task(1);
    log.update(5, 1, { title: "Edited later, arrived first" });
    log.update(2, 1, { title: "Offline edit, arrived last" });
    expect(log.state.tasks[uuid(1)]!.title).toBe("Edited later, arrived first");
  });

  it("merges edits to different fields of the same task", () => {
    const log = new TestLog();
    log.task(1);
    log.update(5, 1, { title: "New title" });
    log.update(2, 1, { dueDate: "2026-02-01" });
    expect(log.state.tasks[uuid(1)]).toMatchObject({ title: "New title", dueDate: "2026-02-01" });
  });

  it("an old 'remove handoff' doesn't undo a newer 'add'", () => {
    const log = new TestLog();
    log.task(1);
    log.task(2);
    log.link(5, 1, 2);
    const payload = { fromTaskId: uuid(1), toTaskId: uuid(2) };
    log.add(3, { type: "handoff.remove", payload });
    expect(Object.values(log.state.handoffs)[0]!.active).toBe(true);
    log.add(6, { type: "handoff.remove", payload });
    expect(Object.values(log.state.handoffs)[0]!.active).toBe(false);
  });

  it("refuses edits to deleted tasks and closed events", () => {
    const log = new TestLog();
    log.task(1);
    log.add(1, { type: "task.delete", payload: { taskId: uuid(1) } });
    expect(checkOp(log.state, log.update(2, 1, { title: "x" }))).toMatch(/deleted/);
    log.add(3, { type: "event.close", payload: {} });
    expect(checkOp(log.state, log.task(2))).toMatch(/closed/);
  });

  it("never mutates its input (React and snapshots rely on this)", () => {
    const log = new TestLog();
    log.task(1);
    const before = log.state;
    const copy = JSON.parse(JSON.stringify(before));
    applyOp(before, log.update(1, 1, { status: "done" }));
    expect(before).toEqual(copy);
  });
});

describe("parseClientOp", () => {
  const base = { opId: uuid(1), eventId: uuid(2), hlc: encodeHlc(T0, 0, "n") };
  it("rejects unknown fields, bad values and impossible dates", () => {
    const update = (fields: unknown) =>
      parseClientOp({ ...base, type: "task.update", payload: { taskId: uuid(3), fields } }).ok;
    expect(update({ title: "ok" })).toBe(true);
    expect(update({})).toBe(false);
    expect(update({ deleted: true })).toBe(false);
    expect(update({ constructor: "x" })).toBe(false);
    expect(update({ status: "finished" })).toBe(false);
    expect(update({ dueDate: "2026-02-31" })).toBe(false);
    expect(update({ plannedDays: Infinity })).toBe(false);
    expect(parseClientOp(null).ok).toBe(false);
  });
  it("drops keys it doesn't know", () => {
    const parsed = parseClientOp({ ...base, type: "event.close", payload: { x: 1 }, evil: 1 });
    expect(parsed).toEqual({ ok: true, value: { ...base, type: "event.close", payload: {} } });
  });
});

describe("access", () => {
  const member = { userId: USER, isAdmin: false, domainIds: [uuid(800)], leadDomainIds: [] };
  it("only a domain's members edit its tasks, and only leads delete", () => {
    const log = new TestLog();
    log.task(1);
    log.task(2, { domainId: uuid(801) });
    const edit = (id: number) => checkAccess(log.state, log.update(1, id, { title: "x" }), member);
    expect(edit(1)).toBeNull();
    expect(edit(2)).toMatch(/domain/);
    const del = log.add(1, { type: "task.delete", payload: { taskId: uuid(1) } });
    expect(checkAccess(log.state, del, member)).toMatch(/lead/);
    expect(checkAccess(log.state, del, { ...member, leadDomainIds: [uuid(800)] })).toBeNull();
    expect(checkAccess(log.state, del, { ...member, isAdmin: true })).toBeNull();
  });
});
