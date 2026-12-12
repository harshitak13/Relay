// Who is alive, and who owns what. Both are "I'm still here" notes in Redis that expire by
// themselves, so a crashed server doesn't need to say goodbye.
import { config } from "../config";
import { key, redis } from "../redis";
import { HashRing } from "./hash-ring";

const NODE_TTL_MS = 3_000;
export const LEASE_TTL_MS = 5_000;
export const RENEW_EVERY_MS = 1_000;

const leaseKey = (eventId: string) => key("lease", eventId);

// Redis' own clock decides who has expired, so servers with different clocks still agree.
const HEARTBEAT = `
  local t = redis.call('TIME')
  local now = t[1] * 1000 + math.floor(t[2] / 1000)
  redis.call('ZADD', KEYS[1], now + ARGV[2], ARGV[1])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
  return redis.call('ZRANGE', KEYS[1], 0, -1)`;

// "Only if it's still mine" must be checked and acted on in one step. With a separate GET and
// then DEL, our lease could expire in between and we'd delete the NEW owner's lease.
const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1]
  then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1]
  then return redis.call('DEL', KEYS[1]) else return 0 end`;

let ring = new HashRing([]);
let timer: NodeJS.Timeout | undefined;

async function heartbeat(nodeId: string): Promise<void> {
  const live = (await redis().eval(HEARTBEAT, 1, key("nodes"), nodeId, NODE_TTL_MS)) as string[];
  ring = new HashRing(live);
}

export async function joinCluster(): Promise<void> {
  const { nodeId } = config();
  await heartbeat(nodeId);
  timer = setInterval(() => {
    heartbeat(nodeId).catch((err: Error) => console.error("Heartbeat failed:", err.message));
  }, RENEW_EVERY_MS);
}

export async function leaveCluster(): Promise<void> {
  clearInterval(timer);
  await redis().zrem(key("nodes"), config().nodeId);
}

export const preferredNode = (eventId: string): string => ring.get(eventId) ?? config().nodeId;

export const leaseHolder = (eventId: string): Promise<string | null> =>
  redis().get(leaseKey(eventId));

/** NX = only if nobody has it. PX = it disappears by itself unless renewed. */
export async function acquireLease(eventId: string): Promise<boolean> {
  const { nodeId } = config();
  return (await redis().set(leaseKey(eventId), nodeId, "PX", LEASE_TTL_MS, "NX")) === "OK";
}
export async function renewLease(eventId: string): Promise<boolean> {
  return (await redis().eval(RENEW, 1, leaseKey(eventId), config().nodeId, LEASE_TTL_MS)) === 1;
}
export async function releaseLease(eventId: string): Promise<void> {
  await redis().eval(RELEASE, 1, leaseKey(eventId), config().nodeId);
}
