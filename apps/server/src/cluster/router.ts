// Gets an op from whichever server the user happens to be connected to, to the one server that
// owns the event. This file is where failover happens.
//
//   who has the lease?  -> me:       process it here
//                       -> another:  send it over via Redis, wait for the answer
//                       -> nobody:   the hash ring says who should take it
import { randomUUID } from "node:crypto";
import type { Op } from "@relay/shared";
import { config } from "../config";
import { EventOwner, type SubmitResult } from "../events/owner";
import { key, publish, subscribe } from "../redis";
import {
  acquireLease,
  LEASE_TTL_MS,
  leaseHolder,
  preferredNode,
  releaseLease,
  RENEW_EVERY_MS,
  renewLease,
} from "./membership";

const RPC_TIMEOUT_MS = 4_000;
const GIVE_UP_AFTER_MS = 15_000; // longer than a full failover (lease TTL + takeover)
const RELEASE_IDLE_AFTER_MS = 60_000;

type LocalResult = SubmitResult | { notOwner: true };
type NodeMessage =
  | { kind: "request"; id: string; from: string; op: Op }
  | { kind: "response"; id: string; result: LocalResult };

interface Owned {
  owner: EventOwner;
  /** Our own estimate of when the lease runs out. Monotonic clock: never jumps. */
  validUntil: number;
}

const owned = new Map<string, Owned>();
const acquiring = new Map<string, Promise<Owned | null>>();
const waiting = new Map<string, (result: LocalResult | null) => void>();
let renewTimer: NodeJS.Timeout | undefined;
let unsubscribe: (() => void) | undefined;
let onClosed: (eventId: string) => void = () => {};
let stopping = false;

const nodeChannel = (nodeId: string) => key("node", nodeId);
const isValid = (o: Owned) => performance.now() < o.validUntil;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startRouter(options: { onClosed: (eventId: string) => void }): Promise<void> {
  onClosed = options.onClosed;
  stopping = false;
  unsubscribe = await subscribe(nodeChannel(config().nodeId), (raw) => {
    const message = JSON.parse(raw) as NodeMessage;
    if (message.kind === "response") {
      waiting.get(message.id)?.(message.result);
      return;
    }
    submitLocally(message.op)
      .catch((err: Error): LocalResult => {
        console.error("Op failed:", err.message);
        return { ok: false, error: "Temporary server problem", retry: true };
      })
      .then((result) =>
        publish(nodeChannel(message.from), { kind: "response", id: message.id, result }),
      )
      .catch(() => {}); // the sender will time out and ask again; opId makes that safe
  });
  renewTimer = setInterval(() => void renewAll(), RENEW_EVERY_MS);
}

/** Graceful shutdown: hand everything back, so others take over now instead of after the TTL. */
export async function stopRouter(): Promise<void> {
  stopping = true;
  clearInterval(renewTimer);
  unsubscribe?.();
  await Promise.allSettled([...owned].map(([eventId, entry]) => giveBack(eventId, entry)));
}

async function giveBack(eventId: string, entry: Owned): Promise<void> {
  owned.delete(eventId); // refuse new ops first, then finish the ones already queued
  await entry.owner.drain();
  // A new op may have made us take it again in the meantime: then keep the lease.
  if (!owned.has(eventId) && !acquiring.has(eventId)) await releaseLease(eventId);
}

/** Submit an op from anywhere in the cluster. Keeps trying through a failover. */
export async function submitOp(op: Op): Promise<SubmitResult> {
  const deadline = performance.now() + GIVE_UP_AFTER_MS;
  while (performance.now() < deadline) {
    try {
      const target = (await leaseHolder(op.eventId)) ?? preferredNode(op.eventId);
      const result =
        target === config().nodeId ? await submitLocally(op) : await submitRemotely(target, op);
      // Refusals are final. "retry" and "not the owner" mean: look up the owner again.
      if (result && !("notOwner" in result) && (result.ok || !result.retry)) return result;
    } catch (err) {
      console.error("Submit attempt failed:", (err as Error).message);
    }
    // No answer. The op may or may not have been stored; trying again is safe either way.
    await sleep(100 + Math.random() * 150);
  }
  return { ok: false, error: "The server is busy, retrying", retry: true };
}

async function submitLocally(op: Op): Promise<LocalResult> {
  const mine = await ensureOwned(op.eventId);
  if (!mine) return { notOwner: true };
  return mine.owner.submit(op, () => isValid(mine) && owned.get(op.eventId) === mine);
}

function submitRemotely(nodeId: string, op: Op): Promise<LocalResult | null> {
  const id = randomUUID();
  return new Promise((resolve) => {
    const finish = (result: LocalResult | null) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), RPC_TIMEOUT_MS);
    waiting.set(id, finish);
    publish(nodeChannel(nodeId), { kind: "request", id, from: config().nodeId, op }).then(
      (receivers) => {
        if (receivers === 0) finish(null); // that server is dead: no point in waiting
      },
      () => finish(null),
    );
  });
}

async function ensureOwned(eventId: string): Promise<Owned | null> {
  const current = owned.get(eventId);
  if (current && isValid(current)) return current;
  if (stopping) return null;
  // Several ops can arrive while we're still loading: they must share one load.
  let pending = acquiring.get(eventId);
  if (!pending) {
    pending = takeOwnership(eventId).finally(() => acquiring.delete(eventId));
    acquiring.set(eventId, pending);
  }
  return pending;
}

async function takeOwnership(eventId: string): Promise<Owned | null> {
  owned.delete(eventId);
  const validUntil = performance.now() + LEASE_TTL_MS; // measured BEFORE asking: never too late
  // renewLease covers "Redis still has our lease, but we had stopped trusting it".
  if (!(await acquireLease(eventId)) && !(await renewLease(eventId))) return null;
  // Lease first, THEN read. The other way round, the old owner could append after we read.
  const owner = await EventOwner.load(eventId, onClosed);
  const entry = { owner, validUntil };
  owned.set(eventId, entry);
  return entry;
}

async function renewAll(): Promise<void> {
  await Promise.all(
    [...owned].map(async ([eventId, entry]) => {
      try {
        if (Date.now() - entry.owner.lastUsed > RELEASE_IDLE_AFTER_MS) {
          // Letting go of quiet events is also how work spreads out again after a new server
          // joins: the next op follows the (new) hash ring.
          await giveBack(eventId, entry);
          return;
        }
        const asked = performance.now();
        if (await renewLease(eventId)) entry.validUntil = asked + LEASE_TTL_MS;
        else if (owned.get(eventId) === entry) owned.delete(eventId);
      } catch (err) {
        // Redis unreachable: validUntil runs out and we stop accepting ops by ourselves.
        console.error("Lease renewal failed:", (err as Error).message);
      }
    }),
  );
}
