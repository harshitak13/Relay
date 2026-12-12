import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  encodeHlc,
  type CatchUp,
  type ClubDetail,
  type EventDetail,
  type MyTurn,
  type PlaybookDetail,
  type ServerMessage,
  type SyncClient,
} from "@relay/shared";
import { Bot, createClubWithEvent, createTask, updateTask } from "../scripts/bot";
import { useTestEnvironment } from "./setup";

let server: Awaited<ReturnType<typeof import("../src/server").startServer>>;
let store: typeof import("../src/events/store");
let db: typeof import("../src/db");
let riya: Bot; // club admin
let arjun: Bot; // member of Design
let clubId: string;
let eventId: string;
let design: string;
let content: string;
const open: SyncClient[] = [];

const join = async (bot: Bot, options?: Parameters<Bot["open"]>[1], event = eventId) => {
  const sync = await bot.open(event, options);
  open.push(sync);
  await vi.waitFor(() => expect(sync.status).toBe("online"), 5000);
  return sync;
};
const settled = (sync: SyncClient) =>
  vi.waitFor(() => expect(sync.pendingCount).toBe(0), { timeout: 10_000 });
const same = (a: SyncClient, b: SyncClient) =>
  vi.waitFor(
    () => {
      expect(a.pendingCount + b.pendingCount).toBe(0);
      expect(a.view).toEqual(b.view);
    },
    { timeout: 10_000 },
  );

beforeAll(async () => {
  await useTestEnvironment();
  const { startServer } = await import("../src/server");
  store = await import("../src/events/store");
  db = await import("../src/db");
  server = await startServer(0);
  const url = () => `http://127.0.0.1:${server.port}`;
  [riya, arjun] = await Promise.all([Bot.signUp("Riya", url), Bot.signUp("Arjun", url)]);
  const created = await createClubWithEvent(riya);
  ({ eventId, design, content } = created);
  clubId = created.club.id;
  await arjun.api("POST", `/invites/${created.club.inviteToken}`);
  await riya.api("PUT", `/clubs/${clubId}/domains/${design}/members/${arjun.user.id}`, {
    isLead: false,
  });
}, 60_000);

afterAll(async () => {
  open.forEach((s) => s.stop());
  await server?.stop();
});

describe("clubs and permissions", () => {
  it("hides clubs, events and invite links from people who shouldn't see them", async () => {
    const stranger = await Bot.signUp("Stranger", () => `http://127.0.0.1:${server.port}`);
    expect((await stranger.request("GET", `/clubs/${clubId}`)).status).toBe(404);
    expect((await stranger.request("GET", `/events/${eventId}`)).status).toBe(404);
    expect((await stranger.request("POST", `/events/${eventId}/catchup`)).status).toBe(404);
    expect((await stranger.request("GET", "/clubs/not-a-uuid")).status).toBe(404);
    expect((await arjun.api<ClubDetail>("GET", `/clubs/${clubId}`)).inviteToken).toBeNull();
    const sync = await stranger.open(eventId);
    open.push(sync);
    await vi.waitFor(() => expect(sync.status).toBe("denied"));
  });

  it("members can't promote themselves, and the last admin can't leave", async () => {
    const path = `/clubs/${clubId}`;
    const me = arjun.user.id;
    const status = async (bot: Bot, ...args: [string, string, unknown?]) =>
      (await bot.request(...args)).status;
    expect(await status(arjun, "PATCH", `${path}/members/${me}`, { isAdmin: true })).toBe(403);
    expect(
      await status(arjun, "PUT", `${path}/domains/${design}/members/${me}`, { isLead: true }),
    ).toBe(403);
    expect(await status(arjun, "POST", `${path}/events`, { name: "x" })).toBe(403);
    expect(await status(riya, "DELETE", `${path}/members/${riya.user.id}`)).toBe(409);
  });

  it("rejects a WebSocket opened by another website, or without signing in", async () => {
    const fails = (socket: ReturnType<Bot["rawSocket"]>) =>
      new Promise<string>((resolve) => {
        socket.on("error", (err) => resolve(err.message));
        socket.on("open", () => resolve("opened"));
      });
    expect(await fails(riya.rawSocket({ Origin: "https://evil.example" }))).toContain("403");
    expect(await fails(riya.rawSocket({ Cookie: "" }))).toContain("401");
  });
});

describe("live editing", () => {
  it("syncs edits, presence and cursors between two people", async () => {
    const seen: ServerMessage[] = [];
    const a = await join(riya);
    const b = await join(arjun, { onMessage: (m) => seen.push(m) });
    const taskId = randomUUID();
    a.dispatch(createTask(design, "Poster", taskId));
    await same(a, b);
    b.dispatch(updateTask(taskId, { status: "in_progress" }));
    await same(a, b);
    expect(a.view.tasks[taskId]!.status).toBe("in_progress");

    a.send({ t: "cursor", cursor: { view: "board", x: 1, y: 2 } });
    await vi.waitFor(() => {
      const presence = seen.filter((m) => m.t === "presence").at(-1);
      expect(presence?.users.map((u) => u.name).sort()).toEqual(["Arjun", "Riya"]);
      expect(seen.find((m) => m.t === "cursor")).toMatchObject({ name: "Riya" });
    });
  });

  it("enforces domains on the server even if the client is modified", async () => {
    const rejected: string[] = [];
    const b = await join(arjun, { onRejected: (r) => rejected.push(r) });
    b.dispatch(createTask(content, "Not my domain"));
    b.dispatch(createTask(randomUUID(), "No such domain"));
    b.dispatch({ type: "event.close", payload: {} });
    await settled(b);
    expect(rejected).toHaveLength(3);
    expect(Object.values(b.view.tasks).some((t) => t.title === "Not my domain")).toBe(false);
  });

  it("merges offline edits; a resent op is stored once", async () => {
    const a = await join(riya);
    const b = await join(arjun);
    const taskId = randomUUID();
    a.dispatch(createTask(design, "Original", taskId));
    await same(a, b);

    a.dropConnection();
    expect(a.status).toBe("offline");
    a.dispatch(updateTask(taskId, { title: "Offline title", dueDate: "2026-12-20" }));
    await new Promise((r) => setTimeout(r, 5));
    b.dispatch(updateTask(taskId, { title: "Newer title" }));
    await same(a, b);
    expect(a.view.tasks[taskId]).toMatchObject({ title: "Newer title", dueDate: "2026-12-20" });

    const { submitOp } = await import("../src/cluster/router");
    const op = {
      ...updateTask(taskId, { title: "Once" }),
      opId: randomUUID(),
      eventId,
      actorId: riya.user.id,
      hlc: encodeHlc(Date.now(), 0, "t"),
    };
    const results = await Promise.all([submitOp(op), submitOp(op), submitOp(op)]);
    expect(new Set(results.map((r) => r.ok && r.seq)).size).toBe(1);
  });

  it("doesn't believe timestamps from the future", async () => {
    const { submitOp } = await import("../src/cluster/router");
    const a = await join(riya);
    const taskId = randomUUID();
    a.dispatch(createTask(design, "T", taskId));
    await settled(a);
    const nextYear = encodeHlc(Date.now() + 3.15e10, 0, "cheater");
    await submitOp({
      ...updateTask(taskId, { title: "I win forever" }),
      opId: randomUUID(),
      eventId,
      actorId: arjun.user.id,
      hlc: nextYear,
    });
    await new Promise((r) => setTimeout(r, 5));
    a.dispatch(updateTask(taskId, { title: "Corrected" }));
    await settled(a);
    expect((await store.loadState(eventId)).tasks[taskId]!.title).toBe("Corrected");
  });

  it("the log survives a second server that wrongly believes it's the owner", async () => {
    // Two owners in one process stand in for two servers during a botched failover.
    const { EventOwner } = await import("../src/events/owner");
    const fresh = (await createClubWithEvent(riya)) as Awaited<
      ReturnType<typeof createClubWithEvent>
    >;
    const [one, two] = await Promise.all([
      EventOwner.load(fresh.eventId, () => {}),
      EventOwner.load(fresh.eventId, () => {}),
    ]);
    const op = (title: string, i: number) => ({
      ...createTask(fresh.design, title),
      opId: randomUUID(),
      eventId: fresh.eventId,
      actorId: riya.user.id,
      hlc: encodeHlc(Date.now(), i, "t"),
    });
    const submit = async (owner: typeof one, title: string, i: number) => {
      const o = op(title, i);
      for (;;) {
        const result = await owner.submit(o, () => true).catch(() => null);
        if (result?.ok) return result.seq;
      }
    };
    const seqs = await Promise.all(
      Array.from({ length: 20 }, (_, i) => submit(i % 2 ? one : two, `T${i}`, i)),
    );
    expect(seqs.sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("rebuilds exactly the same state from a snapshot as from the full log", async () => {
    const fresh = await createClubWithEvent(riya);
    const a = await join(riya, {}, fresh.eventId);
    const taskId = randomUUID();
    a.dispatch(createTask(fresh.design, "T", taskId));
    for (let i = 0; i < 110; i++) a.dispatch(updateTask(taskId, { title: `v${i}` }));
    await settled(a);
    await vi.waitFor(async () => {
      const { rows } = await db
        .db()
        .query("SELECT seq FROM snapshots WHERE event_id = $1", [fresh.eventId]);
      expect(rows).toEqual([{ seq: store.SNAPSHOT_EVERY }]);
    });
    const fromSnapshot = await store.loadState(fresh.eventId);
    await db.db().query("DELETE FROM snapshots WHERE event_id = $1", [fresh.eventId]);
    expect(await store.loadState(fresh.eventId)).toEqual(fromSnapshot);
    expect(fromSnapshot.tasks[taskId]!.title).toBe("v109");
  }, 20_000);

  it("cuts off people the moment they're removed from the club", async () => {
    const temp = await Bot.signUp("Temp", () => `http://127.0.0.1:${server.port}`);
    const { inviteToken } = await riya.api<ClubDetail>("GET", `/clubs/${clubId}`);
    await temp.api("POST", `/invites/${inviteToken}`);
    const sync = await join(temp);
    await riya.api("DELETE", `/clubs/${clubId}/members/${temp.user.id}`);
    await vi.waitFor(() => expect(sync.status).toBe("denied"));
  });
});

describe("catch me up, playbook, next year", () => {
  it("goes through the whole life of an event", async () => {
    const fresh = await createClubWithEvent(riya);
    const club = await riya.api<ClubDetail>("GET", `/clubs/${fresh.club.id}`);
    await arjun.api("POST", `/invites/${club.inviteToken}`);
    await riya.api("PUT", `/clubs/${club.id}/domains/${fresh.design}/members/${arjun.user.id}`, {
      isLead: true,
    });
    const a = await join(riya, {}, fresh.eventId);
    const b = await join(arjun, {}, fresh.eventId);
    const [copy, poster] = [randomUUID(), randomUUID()];
    a.dispatch(createTask(fresh.content, "Poster copy", copy));
    a.dispatch(createTask(fresh.design, "Poster design", poster));
    a.dispatch({ type: "handoff.add", payload: { fromTaskId: copy, toTaskId: poster } });
    a.dispatch(updateTask(copy, { dueDate: "2026-12-10" }));
    await same(a, b);

    // Arjun has seen everything so far, then leaves.
    const catchUp = () => arjun.api<CatchUp | null>("POST", `/events/${fresh.eventId}/catchup`);
    b.send({ t: "seen", seq: b.confirmedSeq });
    await vi.waitFor(async () => expect(await catchUp()).toBeNull());
    b.stop();
    a.dispatch(updateTask(copy, { status: "done" }));
    await settled(a);

    const summary = await catchUp();
    expect(summary).toMatchObject({ status: "ready", source: "template" });
    expect(summary!.facts.yourTurn.titles).toEqual(["Poster design"]);
    expect(summary!.lines[0]).toContain("Poster design");
    expect((await catchUp())!.id).toBe(summary!.id); // cached
    expect((await riya.request("GET", `/events/catchups/${summary!.id}`)).status).toBe(404);
    const turns = await arjun.api<MyTurn[]>("GET", "/events/my-turn");
    expect(turns.map((t) => t.title)).toEqual(["Poster design"]);

    a.dispatch(updateTask(poster, { status: "done" }));
    await settled(a);
    expect((await arjun.request("POST", `/events/${fresh.eventId}/close`)).status).toBe(403);
    await riya.api("POST", `/events/${fresh.eventId}/close`);
    await vi.waitFor(() => expect(a.view.closedAt).not.toBeNull());
    expect(a.dispatch(updateTask(poster, { title: "x" }))).toMatch(/closed/);

    const playbook = await vi.waitFor(
      async () => {
        const p = await riya.api<PlaybookDetail | null>("GET", `/events/${fresh.eventId}/playbook`);
        expect(p).not.toBeNull();
        return p!;
      },
      { timeout: 10_000, interval: 200 },
    );
    expect(playbook.playbook.template.tasks).toHaveLength(2);
    expect(playbook.lessons.length).toBeGreaterThan(0);

    const next = await riya.api<{ id: string }>("POST", `/clubs/${club.id}/events`, {
      name: "SellFiesta 2027",
      eventDate: "2027-12-30",
      fromEventId: fresh.eventId,
    });
    const c = await join(riya, {}, next.id);
    const tasks = Object.values(c.view.tasks);
    expect(tasks.map((t) => t.title).sort()).toEqual(["Poster copy", "Poster design"]);
    expect(tasks.find((t) => t.title === "Poster copy")!.dueDate).toBe("2027-12-10");
    expect(Object.keys(c.view.handoffs)).toHaveLength(1);
    const detail = await riya.api<EventDetail>("GET", `/events/${fresh.eventId}`);
    expect(detail.event.status).toBe("closed");
    // Someone from another club can't clone this playbook.
    const other = await createClubWithEvent(arjun);
    const stolen = await arjun.request("POST", `/clubs/${other.club.id}/events`, {
      name: "x",
      eventDate: "2027-01-01",
      fromEventId: fresh.eventId,
    });
    expect(stolen.status).toBe(404);
  }, 30_000);
});
