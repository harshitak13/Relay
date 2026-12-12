import { describe, expect, it, vi } from "vitest";
import type { Op, StoredOp } from "./ops";
import type { ClientMessage, ServerMessage } from "./protocol";
import { applyOp, checkOp, emptyState } from "./state";
import { MemoryStorage, SyncClient, type SocketLike } from "./sync-client";
import { uuid } from "./test-helpers";

/** A tiny in-memory "owner server": orders ops, dedupes by opId, broadcasts. */
class FakeServer {
  log: StoredOp[] = [];
  state = emptyState();
  sockets = new Set<FakeSocket>();
  loseNextAck = false;

  handle(socket: FakeSocket, message: ClientMessage) {
    if (message.t === "join") {
      socket.deliver({
        t: "welcome",
        connId: "c",
        serverTime: Date.now(),
        ops: this.log.filter((o) => o.seq > message.lastSeenSeq),
      });
    } else if (message.t === "op") {
      const { op } = message;
      let seq = this.log.find((o) => o.opId === op.opId)?.seq;
      if (seq === undefined) {
        const error = checkOp(this.state, op);
        if (error) return socket.deliver({ t: "nack", opId: op.opId, error, retry: false });
        seq = this.append(op, socket);
      }
      if (this.loseNextAck) {
        this.loseNextAck = false;
        return socket.drop();
      }
      socket.deliver({ t: "ack", opId: op.opId, seq });
    }
  }
  append(op: Op, sender?: FakeSocket): number {
    const stored: StoredOp = { ...op, seq: this.log.length + 1 };
    this.log.push(stored);
    this.state = applyOp(this.state, stored);
    for (const s of this.sockets) {
      if (!(s === sender && this.loseNextAck)) s.deliver({ t: "ops", ops: [stored] });
    }
    return stored.seq;
  }
}

class FakeSocket implements SocketLike {
  onopen: ((ev: never) => unknown) | null = null;
  onmessage: ((ev: never) => unknown) | null = null;
  onclose: ((ev: never) => unknown) | null = null;
  onerror: ((ev: never) => unknown) | null = null;
  constructor(private server: FakeServer) {
    server.sockets.add(this);
    queueMicrotask(() => this.onopen?.(undefined as never));
  }
  send(data: string) {
    queueMicrotask(() => this.server.handle(this, JSON.parse(data)));
  }
  deliver(message: ServerMessage) {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) } as never));
  }
  close() {
    this.server.sockets.delete(this);
  }
  drop() {
    this.close();
    queueMicrotask(() => this.onclose?.(undefined as never));
  }
}

let ids = 1000;
async function client(server: FakeServer, name: string, storage = new MemoryStorage()) {
  const net = { up: true };
  const rejected: string[] = [];
  const sync = new SyncClient({
    eventId: uuid(1),
    userId: uuid(900),
    nodeId: name,
    newId: () => uuid(ids++),
    createSocket: () => {
      if (net.up) return new FakeSocket(server);
      const dead = new FakeSocket(new FakeServer());
      dead.onopen = null;
      queueMicrotask(() => dead.onclose?.(undefined as never));
      return dead;
    },
    storage,
    onRejected: (_op, reason) => rejected.push(reason),
  });
  await sync.start();
  return {
    sync,
    storage,
    rejected,
    offline: () => ((net.up = false), sync.dropConnection()),
    online: () => ((net.up = true), sync.reconnectNow()),
  };
}

const create = (id: number) =>
  ({
    type: "task.create",
    payload: {
      taskId: uuid(id),
      domainId: uuid(800),
      title: `Task ${id}`,
      description: "",
      ownerId: null,
      dueDate: null,
      plannedDays: 1,
    },
  }) as const;
const rename = (id: number, title: string) =>
  ({ type: "task.update", payload: { taskId: uuid(id), fields: { title } } }) as const;
const settled = (c: { sync: SyncClient }, seq: number) =>
  vi.waitFor(
    () => {
      expect(c.sync.pendingCount).toBe(0);
      expect(c.sync.confirmedSeq).toBe(seq);
    },
    { timeout: 5000 },
  );

describe("SyncClient", () => {
  it("shows an edit immediately and everyone converges", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    const b = await client(server, "b");
    a.sync.dispatch(create(1));
    expect(a.sync.view.tasks[uuid(1)]).toBeDefined(); // before any round trip
    await settled(a, 1);
    await settled(b, 1);
    expect(a.sync.view).toEqual(server.state);
    expect(b.sync.view).toEqual(server.state);
    a.sync.stop();
    b.sync.stop();
  });

  it("queues edits offline, merges on reconnect, newest edit wins per field", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    const b = await client(server, "b");
    a.sync.dispatch(create(1));
    await settled(a, 1);
    await settled(b, 1);

    a.offline();
    a.sync.dispatch(rename(1, "older, offline"));
    a.sync.dispatch(create(2));
    a.sync.dispatch(rename(2, "made offline"));
    await new Promise((r) => setTimeout(r, 10));
    b.sync.dispatch(rename(1, "newer, online"));
    await settled(b, 2);
    expect(a.sync.pendingCount).toBe(3);

    a.online();
    await settled(a, 5);
    await settled(b, 5);
    expect(a.sync.view).toEqual(b.sync.view);
    expect(a.sync.view.tasks[uuid(1)]!.title).toBe("newer, online");
    expect(a.sync.view.tasks[uuid(2)]!.title).toBe("made offline");
    a.sync.stop();
    b.sync.stop();
  });

  it("resends after a lost ack without applying the edit twice", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    server.loseNextAck = true;
    a.sync.dispatch(create(1));
    await settled(a, 1);
    expect(server.log).toHaveLength(1);
    a.sync.stop();
  });

  it("keeps the queue across a page reload", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    await vi.waitFor(() => expect(a.sync.status).toBe("online"));
    a.offline();
    a.sync.dispatch(create(1));
    a.sync.stop();
    const reloaded = await client(server, "a2", a.storage);
    await settled(reloaded, 1);
    expect(reloaded.storage.pending.size).toBe(0);
    reloaded.sync.stop();
  });

  it("drops a refused edit, says why, and carries on with the rest", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    const b = await client(server, "b");
    a.sync.dispatch(create(1));
    await settled(b, 1);
    a.offline();
    a.sync.dispatch(rename(1, "too late"));
    a.sync.dispatch(create(2));
    b.sync.dispatch({ type: "task.delete", payload: { taskId: uuid(1) } });
    await settled(b, 2);
    a.online();
    await settled(a, 3);
    expect(a.rejected).toEqual(["That task was deleted"]);
    expect(a.sync.view).toEqual(server.state);
    a.sync.stop();
    b.sync.stop();
  });

  it("notices a gap and asks for the missing ops", async () => {
    const server = new FakeServer();
    const a = await client(server, "a");
    await vi.waitFor(() => expect(a.sync.status).toBe("online"));
    const [socket] = server.sockets;
    server.sockets.clear(); // a misses this broadcast
    const b = await client(server, "b");
    b.sync.dispatch(create(1));
    await settled(b, 1);
    server.sockets.add(socket!);
    b.sync.dispatch(create(2)); // a sees seq 2 while holding seq 0
    await settled(a, 2);
    expect(a.sync.view).toEqual(server.state);
    a.sync.stop();
    b.sync.stop();
  });
});
