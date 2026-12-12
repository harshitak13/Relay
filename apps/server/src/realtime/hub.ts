// The WebSocket side: connections, and one ROOM per event on this server.
//
// An op's journey:  browser A -> its server -> (router) -> owner server -> Postgres
//                   -> Redis channel of the event -> every server with a room -> browsers
import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import cookieParser from "cookie-parser";
import { WebSocket, WebSocketServer } from "ws";
import {
  isUuid,
  parseClientOp,
  type ClientMessage,
  type CursorPosition,
  type PresenceUser,
  type ServerMessage,
} from "@relay/shared";
import { eventContext, watchAccess } from "../access";
import { authenticateCookies, revokedSessions } from "../auth/sessions";
import { submitOp } from "../cluster/router";
import { db } from "../db";
import { eventChannel } from "../events/owner";
import { headSeq, loadState, opsBetween } from "../events/store";
import { publish, subscribe } from "../redis";
import { findUserById } from "../users";
import { listPresence, refreshPresence, removePresence } from "./presence";

const TICK_MS = 5_000;
const MAX_CATCH_UP_OPS = 500; // further behind than this: sending the whole state is cheaper
const MAX_BUFFERED_BYTES = 2_000_000;
const MAX_MESSAGES_PER_SECOND = 100;

interface Connection {
  id: string;
  socket: WebSocket;
  userId: string;
  sid: string;
  name: string;
  room: Room | null;
  /** Broadcasts that arrive while "welcome" is being prepared wait here. */
  held: string[] | null;
  alive: boolean;
  messages: number;
  /** Messages of one connection are handled strictly in order. */
  queue: Promise<void>;
}

interface Room {
  eventId: string;
  clubId: string;
  connections: Set<Connection>;
  ready: Promise<() => void>;
  presence: string;
}

const connections = new Set<Connection>();
const rooms = new Map<string, Room>();
const parseCookies = cookieParser();
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
let timers: NodeJS.Timeout[] = [];
let unwatch: (() => void) | undefined;

export async function startHub(server: Server): Promise<void> {
  server.on("upgrade", (req, socket, head) => {
    handleUpgrade(req, socket, head).catch((err: Error) => {
      console.error("WebSocket handshake failed:", err.message);
      socket.destroy();
    });
  });
  unwatch = await watchAccess((clubId) => void recheckMembers(clubId));
  const every = (ms: number, run: () => Promise<void>) =>
    setInterval(() => {
      run().catch((err: Error) => console.error("Hub timer:", err.message));
    }, ms);
  timers = [
    every(TICK_MS, tick),
    every(30_000, closeLoggedOut),
    setInterval(() => connections.forEach((c) => (c.messages = 0)), 1_000),
  ];
}

export async function stopHub(): Promise<void> {
  timers.forEach(clearInterval);
  unwatch?.();
  const leaving = [...connections].map(async (c) => {
    c.socket.close(1012, "Server restarting"); // clients reconnect, landing on another server
    await leave(c);
  });
  await Promise.allSettled(leaving);
}

async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  socket.on("error", () => {});
  const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  if (new URL(req.url ?? "/", "http://x").pathname !== "/ws") return void reject("404 Not Found");

  // Browsers don't apply CORS to WebSockets: any website could open one to us, and cookies
  // might come along (cross-site WebSocket hijacking). So check where the page came from.
  // Only the host name: in development the page is on :3000 and this server on :4000.
  const { origin, host } = req.headers;
  if (origin) {
    const from = URL.canParse(origin) ? new URL(origin).hostname : null;
    if (!from || from !== new URL(`http://${host}`).hostname) return void reject("403 Forbidden");
  }

  await new Promise<void>((resolve) => parseCookies(req as never, {} as never, () => resolve()));
  const cookies = (req as IncomingMessage & { cookies?: Record<string, unknown> }).cookies;
  const session = await authenticateCookies(cookies);
  const user = session && (await findUserById(session.payload.sub));
  if (!user) return void reject("401 Unauthorized");

  wss.handleUpgrade(req, socket, head, (ws) => {
    const connection: Connection = {
      id: randomUUID(),
      socket: ws,
      userId: user.id,
      sid: session.payload.sid,
      name: user.name,
      room: null,
      held: null,
      alive: true,
      messages: 0,
      queue: Promise.resolve(),
    };
    connections.add(connection);
    ws.on("pong", () => (connection.alive = true));
    ws.on("error", () => {}); // "close" always follows
    ws.on("close", () => {
      connections.delete(connection);
      leave(connection).catch((err: Error) => console.error("Leave failed:", err.message));
    });
    ws.on("message", (data) => {
      connection.alive = true;
      if (++connection.messages > MAX_MESSAGES_PER_SECOND) return ws.close(1008, "Too fast");
      let message: ClientMessage;
      try {
        message = JSON.parse(String(data)) as ClientMessage;
      } catch {
        return ws.close(1003, "Invalid JSON");
      }
      connection.queue = connection.queue
        .then(() => handle(connection, message))
        .catch((err: Error) => {
          // Don't leave the client waiting in an unknown state: it will reconnect and resume.
          console.error("Message failed:", err.message);
          ws.close(1011, "Server error");
        });
    });
  });
}

/** The shape of `message` is untrusted JSON, so every field is checked before use. */
async function handle(c: Connection, message: ClientMessage): Promise<void> {
  if (c.socket.readyState !== WebSocket.OPEN) return;
  switch (message?.t) {
    case "join": {
      const { eventId, lastSeenSeq } = message;
      if (!isUuid(eventId) || !Number.isSafeInteger(lastSeenSeq) || lastSeenSeq < 0) {
        return c.socket.close(1008, "Bad join");
      }
      return join(c, eventId, lastSeenSeq);
    }
    case "op": {
      const parsed = parseClientOp(message.op);
      if (!parsed.ok || parsed.value.eventId !== c.room?.eventId) {
        const opId: unknown = message.op?.opId;
        if (!isUuid(opId)) return c.socket.close(1008, "Bad op");
        const error = parsed.ok ? "Wrong event" : parsed.error;
        return send(c, { t: "nack", opId, error, retry: false });
      }
      // The actor is whoever authenticated this socket, never what the message claims.
      const op = { ...parsed.value, actorId: c.userId };
      const result = await submitOp(op);
      return send(
        c,
        result.ok
          ? { t: "ack", opId: op.opId, seq: result.seq }
          : { t: "nack", opId: op.opId, error: result.error, retry: result.retry },
      );
    }
    case "cursor": {
      if (!c.room || !validCursor(message.cursor)) return;
      return broadcast(c.room, {
        t: "cursor",
        connId: c.id,
        name: c.name,
        cursor: message.cursor && {
          view: message.cursor.view,
          x: message.cursor.x,
          y: message.cursor.y,
        },
      });
    }
    case "typing": {
      if (!c.room || (message.taskId !== null && !isUuid(message.taskId))) return;
      return broadcast(c.room, {
        t: "typing",
        connId: c.id,
        name: c.name,
        taskId: message.taskId,
      });
    }
    case "seen": {
      if (!c.room || !Number.isSafeInteger(message.seq) || message.seq < 0) return;
      // GREATEST: an old tab reporting late must not move the bookmark backwards.
      // LEAST: and nobody can claim to have seen the future.
      await db().query(
        `INSERT INTO event_cursors (user_id, event_id, last_seen_seq)
         SELECT $1, $2, LEAST($3, coalesce(max(seq), 0)) FROM operations WHERE event_id = $2
         ON CONFLICT (user_id, event_id) DO UPDATE
         SET last_seen_seq = GREATEST(event_cursors.last_seen_seq, excluded.last_seen_seq),
             updated_at = now()`,
        [c.userId, c.room.eventId, message.seq],
      );
      return;
    }
    default:
      return c.socket.close(1008, "Unknown message");
  }
}

const validCursor = (cursor: CursorPosition | null) =>
  cursor === null ||
  (typeof cursor === "object" &&
    (cursor.view === "board" || cursor.view === "map") &&
    Number.isFinite(cursor.x) &&
    Number.isFinite(cursor.y));

async function join(c: Connection, eventId: string, lastSeenSeq: number): Promise<void> {
  const context = await eventContext(eventId, c.userId);
  if (!context) {
    send(c, { t: "denied", error: "This event doesn't exist, or you're not in its club" });
    return;
  }
  const isNew = c.room?.eventId !== eventId;
  if (isNew) await leave(c);

  // Order matters: FIRST listen for new ops (and hold them back), THEN read the log. The other
  // way round, an op stored between the two steps would be missed. The overlap this creates is
  // harmless, because clients skip any seq they already have.
  c.held = [];
  if (isNew) enterRoom(c, eventId, context.clubId);
  await c.room!.ready;

  const head = await headSeq(eventId);
  const behind = head - lastSeenSeq;
  const canResume = lastSeenSeq > 0 && behind >= 0 && behind <= MAX_CATCH_UP_OPS;
  const content = canResume
    ? { ops: await opsBetween(eventId, lastSeenSeq) }
    : { state: await loadState(eventId) };
  send(c, { t: "welcome", connId: c.id, serverTime: Date.now(), ...content });
  for (const raw of c.held) c.socket.send(raw);
  c.held = null;

  if (isNew && c.room) {
    await refreshPresence(eventId, [toPresence(c)]);
    if (c.socket.readyState !== WebSocket.OPEN) await removePresence(eventId, c.id);
    await publish(eventChannel(eventId), { t: "presence-changed" });
  }
}

function enterRoom(c: Connection, eventId: string, clubId: string): void {
  let room = rooms.get(eventId);
  if (!room) {
    const created: Room = {
      eventId,
      clubId,
      connections: new Set(),
      presence: "",
      ready: subscribe(eventChannel(eventId), (raw) => onEventMessage(created, raw)),
    };
    room = created;
    rooms.set(eventId, room);
  }
  room.connections.add(c);
  c.room = room;
}

async function leave(c: Connection): Promise<void> {
  const room = c.room;
  if (!room) return;
  c.room = null;
  room.connections.delete(c);
  if (room.connections.size === 0) {
    rooms.delete(room.eventId);
    room.ready.then((unsubscribe) => unsubscribe()).catch(() => {});
  }
  await removePresence(room.eventId, c.id);
  await publish(eventChannel(room.eventId), { t: "presence-changed" });
}

/** Something was published on an event's channel, by any server (including this one). */
function onEventMessage(room: Room, raw: string): void {
  const message = JSON.parse(raw) as ServerMessage | { t: "presence-changed" };
  if (message.t === "presence-changed") {
    sendPresence(room).catch((err: Error) => console.error("Presence:", err.message));
    return;
  }
  const sender = message.t === "cursor" || message.t === "typing" ? message.connId : null;
  for (const c of room.connections) if (c.id !== sender) sendRaw(c, raw);
}

async function broadcast(room: Room, message: ServerMessage): Promise<void> {
  await publish(eventChannel(room.eventId), message);
}

async function sendPresence(room: Room, onlyIfChanged = false): Promise<void> {
  const raw = JSON.stringify({
    t: "presence",
    users: await listPresence(room.eventId),
  } satisfies ServerMessage);
  if (onlyIfChanged && raw === room.presence) return;
  room.presence = raw;
  for (const c of room.connections) sendRaw(c, raw);
}

const send = (c: Connection, message: ServerMessage) => {
  if (c.socket.readyState === WebSocket.OPEN) c.socket.send(JSON.stringify(message));
};

function sendRaw(c: Connection, raw: string): void {
  if (c.held) {
    c.held.push(raw);
    return;
  }
  if (c.socket.readyState !== WebSocket.OPEN) return;
  // Backpressure: someone on a terrible connection can't keep up and messages pile up in OUR
  // memory. Cut them off; they resume from their last seq when the network is better.
  if (c.socket.bufferedAmount > MAX_BUFFERED_BYTES) return c.socket.terminate();
  c.socket.send(raw);
}

const toPresence = (c: Connection): PresenceUser => ({
  connId: c.id,
  userId: c.userId,
  name: c.name,
});

/**
 * Heartbeat. A dropped WiFi connection doesn't send "goodbye": TCP can take many minutes to
 * notice. So we ping, and whoever hasn't answered by the next tick is gone.
 */
async function tick(): Promise<void> {
  for (const c of connections) {
    if (!c.alive) {
      c.socket.terminate();
      continue;
    }
    c.alive = false;
    c.socket.ping();
  }
  await Promise.all(
    [...rooms.values()].map(async (room) => {
      await refreshPresence(room.eventId, [...room.connections].map(toPresence));
      await sendPresence(room, true);
      // Redis pub/sub is fire-and-forget. If the LAST op's message got lost, no later op would
      // reveal the gap, so we regularly tell clients where the log really ends.
      const raw = JSON.stringify({ t: "head", seq: await headSeq(room.eventId) });
      for (const c of room.connections) sendRaw(c, raw);
    }),
  );
}

/** Roles or membership changed: whoever lost access must stop receiving updates now. */
async function recheckMembers(clubId: string): Promise<void> {
  for (const room of [...rooms.values()].filter((r) => r.clubId === clubId)) {
    for (const c of [...room.connections]) {
      const context = await eventContext(room.eventId, c.userId).catch(() => undefined);
      if (context === null) {
        send(c, { t: "denied", error: "You're no longer a member of this club" });
        c.socket.close(1008, "No access");
      }
    }
  }
}

async function closeLoggedOut(): Promise<void> {
  if (connections.size === 0) return;
  const revoked = await revokedSessions([...new Set([...connections].map((c) => c.sid))]);
  for (const c of connections) if (revoked.has(c.sid)) c.socket.close(1008, "Signed out");
}
