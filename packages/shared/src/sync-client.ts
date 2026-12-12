// The client half of the sync engine. No React and no browser APIs in here: the socket and
// the storage are passed in, so the web app, the tests and the chaos bots all run THIS code.
//
//   confirmed  = what the server has told us (exactly the log up to confirmed.seq)
//   pending    = our own edits the server hasn't confirmed yet (the offline queue)
//   view       = confirmed + pending replayed on top   <- what the user sees
//
// An edit shows up instantly (optimistic), survives offline, and if the server orders things
// differently or refuses it, the view simply recomputes. There is no separate "undo" code.
import { HybridClock } from "./hlc";
import type { Op, OpBody, StoredOp } from "./ops";
import type { ClientMessage, ServerMessage } from "./protocol";
import { applyOp, checkOp, emptyState, type EventState } from "./state";

export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev: never) => unknown) | null;
  onmessage: ((ev: never) => unknown) | null;
  onclose: ((ev: never) => unknown) | null;
  onerror: ((ev: never) => unknown) | null;
}

export interface SyncStorage {
  load(): Promise<{ state: EventState | null; clockOffset: number; pending: Op[] }>;
  saveState(state: EventState, clockOffset: number): Promise<void>;
  addPending(op: Op): Promise<void>;
  removePending(opId: string): Promise<void>;
}

export type SyncStatus = "connecting" | "online" | "offline" | "denied";

export interface SyncOptions {
  eventId: string;
  userId: string;
  nodeId: string;
  newId: () => string;
  createSocket: () => SocketLike;
  storage: SyncStorage;
  /** View, status or pending count changed. */
  onChange?: () => void;
  /** Everything that isn't sync: presence, cursors, typing. */
  onMessage?: (message: ServerMessage) => void;
  onRejected?: (op: Op, reason: string) => void;
}

const SILENCE_LIMIT_MS = 15_000; // the server sends "head" every 5s; 3 missed = dead connection
const MAX_BACKOFF_MS = 8_000;

export class SyncClient {
  status: SyncStatus = "connecting";
  private confirmed = emptyState();
  private pending: Op[] = [];
  /** opId -> seq, for ops that were acknowledged before the log reached us up to that seq. */
  private acked = new Map<string, number>();
  private inFlight: string | null = null;
  private socket: SocketLike | null = null;
  private clockOffset = 0;
  private readonly clock: HybridClock;
  private cachedView: EventState | null = null;
  private attempts = 0;
  private lastHeard = 0;
  private gapRequested = false;
  private welcomed = false;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: SyncOptions) {
    // Our clock = this device's clock corrected by the server's, so a laptop that is set
    // 3 hours wrong doesn't win (or lose) every conflict.
    this.clock = new HybridClock(options.nodeId, () => Date.now() + this.clockOffset);
  }

  async start(): Promise<void> {
    const saved = await this.options.storage.load();
    if (this.stopped) return;
    if (saved.state) this.confirmed = saved.state;
    this.clockOffset = saved.clockOffset;
    this.pending = saved.pending.sort((a, b) => (a.hlc < b.hlc ? -1 : 1));
    for (const op of this.pending) this.clock.receive(op.hlc);
    this.changed();
    this.connect();
    this.watchdog = setInterval(() => {
      if (this.socket && Date.now() - this.lastHeard > SILENCE_LIMIT_MS) this.disconnected();
    }, 2_000);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.watchdog);
    this.saveNow();
    this.dropSocket();
  }

  get view(): EventState {
    if (!this.cachedView) {
      let view = this.confirmed;
      for (const op of this.pending) {
        // Someone else's change may have made our pending edit impossible (e.g. they deleted
        // the task). Skip it here; the server will refuse it and tell us why.
        if (checkOp(view, op) === null) view = applyOp(view, op);
      }
      this.cachedView = view;
    }
    return this.cachedView;
  }

  get confirmedSeq(): number {
    return this.confirmed.seq;
  }
  get pendingCount(): number {
    return this.pending.length;
  }
  /** True once there's something real to show (from disk or from the server). */
  get hasData(): boolean {
    return this.confirmed.seq > 0 || this.welcomed;
  }

  /** Make an edit. Returns an error message if it's not allowed, otherwise null. */
  dispatch(body: OpBody): string | null {
    const op: Op = {
      ...body,
      opId: this.options.newId(),
      eventId: this.options.eventId,
      actorId: this.options.userId,
      hlc: this.clock.tick(),
    };
    const problem = checkOp(this.view, op);
    if (problem) return problem;
    this.pending.push(op);
    // Write to disk first, send second: if the tab dies right after the send, we'll resend
    // on the next visit and the server ignores the duplicate (same opId).
    void this.options.storage.addPending(op).finally(() => this.flush());
    this.changed();
    return null;
  }

  send(message: ClientMessage): void {
    if (this.status === "online") this.socket?.send(JSON.stringify(message));
  }

  /** The browser says the network is back: don't sit out the rest of the backoff. */
  reconnectNow(): void {
    if (this.socket || this.stopped || this.status === "denied") return;
    clearTimeout(this.reconnectTimer);
    this.connect();
  }

  /** Cuts the connection. Used by tests and bots to simulate bad WiFi. */
  dropConnection(): void {
    this.disconnected();
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.attempts === 0) this.setStatus("connecting");
    const socket = this.options.createSocket();
    this.socket = socket;
    this.lastHeard = Date.now();
    const current = () => this.socket === socket;
    socket.onopen = () => {
      if (current()) this.join();
    };
    socket.onmessage = (ev: { data: unknown }) => {
      if (!current()) return;
      this.lastHeard = Date.now();
      this.receive(JSON.parse(String(ev.data)) as ServerMessage);
    };
    socket.onclose = () => {
      if (current()) this.disconnected();
    };
    socket.onerror = () => {}; // always followed by onclose
  }

  private join(): void {
    const message: ClientMessage = {
      t: "join",
      eventId: this.options.eventId,
      lastSeenSeq: this.confirmed.seq,
    };
    this.socket?.send(JSON.stringify(message));
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socket = null; // first, so its late events are ignored
    this.inFlight = null;
    this.gapRequested = false;
    clearTimeout(this.retryTimer);
    socket?.close();
  }

  private disconnected(): void {
    this.dropSocket();
    if (this.stopped || this.status === "denied") return;
    this.attempts++;
    this.setStatus("offline");
    // Exponential backoff with jitter. Without the randomness, every client of a crashed
    // server would reconnect at the same instant and knock the next one over.
    const ceiling = Math.min(MAX_BACKOFF_MS, 250 * 2 ** Math.min(this.attempts, 6));
    this.reconnectTimer = setTimeout(
      () => this.connect(),
      ceiling / 2 + Math.random() * (ceiling / 2),
    );
  }

  private receive(message: ServerMessage): void {
    switch (message.t) {
      case "welcome":
        this.clockOffset = message.serverTime - Date.now();
        this.gapRequested = false;
        this.attempts = 0;
        this.welcomed = true;
        if (message.state) this.replaceState(message.state);
        if (message.ops) this.applyRemote(message.ops);
        this.status = "online";
        this.changed();
        this.flush();
        break;
      case "ops":
        this.applyRemote(message.ops);
        this.changed();
        this.flush();
        break;
      case "ack":
        if (this.inFlight === message.opId) this.inFlight = null;
        this.acked.set(message.opId, message.seq);
        this.settleAcked();
        this.changed();
        this.flush();
        break;
      case "nack": {
        if (this.inFlight !== message.opId) break;
        this.inFlight = null;
        if (message.retry) {
          this.retryTimer = setTimeout(() => this.flush(), 500);
          break;
        }
        const op = this.pending.find((p) => p.opId === message.opId);
        this.removePending(message.opId);
        this.changed();
        if (op) this.options.onRejected?.(op, message.error);
        this.flush();
        break;
      }
      case "head":
        if (message.seq > this.confirmed.seq) this.requestGap();
        break;
      case "denied":
        this.setStatus("denied");
        this.dropSocket();
        this.options.onMessage?.(message);
        break;
      default:
        this.options.onMessage?.(message);
    }
  }

  private applyRemote(ops: StoredOp[]): void {
    for (const op of ops) {
      if (op.seq <= this.confirmed.seq) continue; // duplicate delivery: harmless
      if (op.seq > this.confirmed.seq + 1) {
        // We missed something in between. Applying this one now would give us a state nobody
        // else has, so ask for everything after what we do have.
        this.requestGap();
        break;
      }
      this.confirmed = applyOp(this.confirmed, op);
      this.clock.receive(op.hlc);
      if (this.pending.some((p) => p.opId === op.opId)) {
        if (this.inFlight === op.opId) this.inFlight = null;
        this.removePending(op.opId);
      }
    }
    this.settleAcked();
    this.saveSoon();
  }

  private replaceState(state: EventState): void {
    this.confirmed = state;
    for (const task of Object.values(state.tasks)) {
      for (const hlc of Object.values(task.clocks)) this.clock.receive(hlc);
    }
    for (const handoff of Object.values(state.handoffs)) this.clock.receive(handoff.clock);
    this.settleAcked();
    this.saveSoon();
  }

  /** An acked op leaves `pending` only once `confirmed` contains it, so it never flickers. */
  private settleAcked(): void {
    for (const [opId, seq] of this.acked) {
      if (seq <= this.confirmed.seq) {
        this.acked.delete(opId);
        this.removePending(opId);
      }
    }
  }

  private requestGap(): void {
    if (this.gapRequested) return;
    this.gapRequested = true;
    this.join();
  }

  /**
   * Sends the queue ONE op at a time, waiting for each answer. Order matters: "create task"
   * must not be retried after "edit that task" was already refused because it didn't exist.
   */
  private flush(): void {
    if (this.status !== "online" || this.inFlight) return;
    const next = this.pending.find((op) => !this.acked.has(op.opId));
    if (!next) return;
    this.inFlight = next.opId;
    this.socket?.send(JSON.stringify({ t: "op", op: next } satisfies ClientMessage));
  }

  private removePending(opId: string): void {
    this.pending = this.pending.filter((p) => p.opId !== opId);
    void this.options.storage.removePending(opId);
  }

  private saveSoon(): void {
    this.saveTimer ??= setTimeout(() => this.saveNow(), 300);
  }
  private saveNow(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (this.confirmed.seq > 0) {
      void this.options.storage.saveState(this.confirmed, this.clockOffset);
    }
  }

  private setStatus(status: SyncStatus): void {
    this.status = status;
    this.changed();
  }
  private changed(): void {
    this.cachedView = null;
    this.options.onChange?.();
  }
}

/** Keeps everything in memory. For tests and bots; the web app uses IndexedDB. */
export class MemoryStorage implements SyncStorage {
  state: EventState | null = null;
  clockOffset = 0;
  pending = new Map<string, Op>();
  async load() {
    return {
      state: this.state,
      clockOffset: this.clockOffset,
      pending: [...this.pending.values()],
    };
  }
  async saveState(state: EventState, clockOffset: number) {
    this.state = state;
    this.clockOffset = clockOffset;
  }
  async addPending(op: Op) {
    this.pending.set(op.opId, op);
  }
  async removePending(opId: string) {
    this.pending.delete(opId);
  }
}
