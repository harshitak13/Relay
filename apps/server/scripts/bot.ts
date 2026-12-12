// A pretend user for tests: signs up over HTTP and edits through the REAL SyncClient, the same
// code the browser runs. Only the socket and the storage differ.
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import {
  MemoryStorage,
  SyncClient,
  type ClubDetail,
  type OpBody,
  type PublicUser,
  type ServerMessage,
  type SocketLike,
} from "@relay/shared";

export class Bot {
  user!: PublicUser;
  private cookie = "";

  private constructor(private readonly baseUrl: () => string) {}

  /** baseUrl is a function so that a bot can be sent to another server after a crash. */
  static async signUp(name: string, baseUrl: () => string): Promise<Bot> {
    const bot = new Bot(baseUrl);
    const { user } = await bot.api<{ user: PublicUser }>("POST", "/auth/register", {
      name,
      email: `${name.toLowerCase()}-${randomUUID()}@bots.test`,
      password: "correct-horse",
    });
    bot.user = user;
    return bot;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(this.baseUrl() + path, {
      method,
      headers: { "Content-Type": "application/json", Cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const cookies = res.headers.getSetCookie();
    if (cookies.length) this.cookie = cookies.map((c) => c.split(";")[0]).join("; ");
    return res;
  }

  async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  rawSocket(headers: Record<string, string> = {}): WebSocket {
    const url = `${this.baseUrl()
      .replace(/^http/, "ws")
      .replace(/\/api$/, "")}/ws`;
    return new WebSocket(url, {
      headers: { Cookie: this.cookie, ...headers },
      handshakeTimeout: 3_000,
    });
  }

  async open(
    eventId: string,
    options: {
      storage?: MemoryStorage;
      onMessage?: (message: ServerMessage) => void;
      onRejected?: (reason: string) => void;
    } = {},
  ): Promise<SyncClient> {
    const sync = new SyncClient({
      eventId,
      userId: this.user.id,
      nodeId: randomUUID().slice(0, 8),
      newId: randomUUID,
      createSocket: () => this.rawSocket() as unknown as SocketLike,
      storage: options.storage ?? new MemoryStorage(),
      onMessage: options.onMessage,
      onRejected: (_op, reason) => options.onRejected?.(reason),
    });
    await sync.start();
    return sync;
  }
}

export async function createClubWithEvent(admin: Bot) {
  const club = await admin.api<ClubDetail>("POST", "/clubs", {
    name: "E-Cell",
    domains: ["Design", "Content"],
  });
  const { id: eventId } = await admin.api<{ id: string }>("POST", `/clubs/${club.id}/events`, {
    name: "SellFiesta 2026",
    eventDate: "2026-12-30",
  });
  const domain = (name: string) => club.domains.find((d) => d.name === name)!.id;
  return { club, eventId, design: domain("Design"), content: domain("Content") };
}

export const createTask = (domainId: string, title: string, taskId = randomUUID()): OpBody => ({
  type: "task.create",
  payload: {
    taskId,
    domainId,
    title,
    description: "",
    ownerId: null,
    dueDate: null,
    plannedDays: 1,
  },
});

export const updateTask = (
  taskId: string,
  fields: Extract<OpBody, { type: "task.update" }>["payload"]["fields"],
): OpBody => ({ type: "task.update", payload: { taskId, fields } });
