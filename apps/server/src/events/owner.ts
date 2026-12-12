// EventOwner: the single place where ops of one event are put in order.
//
// Every event has exactly one owner at a time, somewhere in the cluster. It holds the state in
// memory and handles ops strictly one by one, so "check the rules, then append" can't race.
import {
  applyOp,
  checkAccess,
  checkOp,
  hlcMillis,
  HybridClock,
  type EventState,
  type Op,
  type StoredOp,
} from "@relay/shared";
import { eventContext, type EventContext } from "../access";
import { config } from "../config";
import { transaction } from "../db";
import { key, publish } from "../redis";
import {
  findSeqByOpId,
  insertOp,
  isUniqueViolation,
  loadState,
  saveSnapshot,
  SNAPSHOT_EVERY,
} from "./store";

export type SubmitResult = { ok: true; seq: number } | { ok: false; error: string; retry: boolean };

const refuse = (error: string): SubmitResult => ({ ok: false, error, retry: false });

/** Clients' HLCs may run this far ahead of us before we stop believing them. */
const MAX_FUTURE_MS = 5_000;

export const eventChannel = (eventId: string) => key("event", eventId);

export class EventOwner {
  lastUsed = Date.now();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly clock = new HybridClock(config().nodeId);

  private constructor(
    readonly eventId: string,
    private state: EventState,
    private readonly onClosed: (eventId: string) => void,
  ) {}

  static async load(eventId: string, onClosed: (eventId: string) => void): Promise<EventOwner> {
    return new EventOwner(eventId, await loadState(eventId), onClosed);
  }

  /** Runs after everything already queued has finished: one op at a time, in arrival order. */
  submit(op: Op, stillOwner: () => boolean): Promise<SubmitResult> {
    const result = this.queue.then(() => {
      this.lastUsed = Date.now();
      if (!stillOwner()) return { ok: false, error: "Ownership moved", retry: true } as const;
      return this.process(op);
    });
    this.queue = result.catch(() => {});
    return result;
  }

  /** Resolves when everything queued so far is done. */
  async drain(): Promise<void> {
    await this.queue;
  }

  private async process(op: Op, isSecondTry = false): Promise<SubmitResult> {
    // 1. Seen it before? The client didn't get our first answer and sent it again (at-least-
    //    once delivery). Give the same answer. Must come before the rules: otherwise a resent
    //    "create" would be refused with "already exists".
    const existing = await findSeqByOpId(this.eventId, op.opId);
    if (existing !== null) return { ok: true, seq: existing };

    // 2. Is it allowed?
    const context = await eventContext(this.eventId, op.actorId);
    if (!context) return refuse("You're not a member of this club");
    const problem =
      checkOp(this.state, op) ??
      checkAccess(this.state, op, context.access) ??
      checkReferences(op, context);
    if (problem) return refuse(problem);

    // 3. Give it its place in history.
    const stored: StoredOp = { ...op, hlc: this.trustworthyHlc(op.hlc), seq: this.state.seq + 1 };
    try {
      await transaction(async (client) => {
        await insertOp(client, stored);
        if (stored.type === "event.close") {
          await client.query("UPDATE events SET status = 'closed' WHERE id = $1", [this.eventId]);
        }
      });
    } catch (err) {
      // Either way our in-memory state can no longer be trusted: the write may have landed
      // even though we saw an error (connection lost while committing).
      this.state = await loadState(this.eventId);
      // Someone else wrote this seq: another server took over and we didn't know yet. The
      // primary key has just protected the log. Look again with the up-to-date state.
      if (isUniqueViolation(err) && !isSecondTry) return this.process(op, true);
      throw err;
    }

    // 4. It's on disk. Only NOW may anyone be told about it: if we announced first and then
    //    crashed, people would have seen an edit that no longer exists.
    this.state = applyOp(this.state, stored);
    this.clock.receive(stored.hlc);
    publish(eventChannel(this.eventId), { t: "ops", ops: [stored] }).catch((err: Error) =>
      // Not fatal: clients notice the gap from the next "head" message and fetch the op.
      console.error("Broadcast failed:", err.message),
    );
    if (stored.seq % SNAPSHOT_EVERY === 0) {
      saveSnapshot(this.eventId, this.state).catch((err: Error) =>
        console.error("Snapshot failed:", err.message),
      );
    }
    if (stored.type === "event.close") this.onClosed(this.eventId);
    return { ok: true, seq: stored.seq };
  }

  /**
   * A past timestamp is normal (offline edits). One from the future is a broken or dishonest
   * clock, and would win every conflict until that time arrives. Replace it with our own.
   */
  private trustworthyHlc(hlc: string): string {
    return hlcMillis(hlc) <= Date.now() + MAX_FUTURE_MS ? hlc : this.clock.tick();
  }
}

/** The database can't check these with foreign keys, because tasks only exist inside the log. */
function checkReferences(op: Op, context: EventContext): string | null {
  if (op.type === "task.create" && !context.clubDomainIds.has(op.payload.domainId)) {
    return "That domain doesn't belong to this club";
  }
  const ownerId =
    op.type === "task.create"
      ? op.payload.ownerId
      : op.type === "task.update"
        ? op.payload.fields.ownerId
        : null;
  if (ownerId && !context.clubMemberIds.has(ownerId)) return "That person isn't in this club";
  return null;
}
