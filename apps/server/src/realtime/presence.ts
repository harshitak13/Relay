// Who is looking at an event right now, across ALL servers. Kept in a Redis hash:
//   field = connection id, value = who + until when this entry counts
// Entries are refreshed while the connection lives. If a server crashes, nobody removes its
// entries, but nobody refreshes them either, so they fade out by themselves.
import type { PresenceUser } from "@relay/shared";
import { key, redis } from "../redis";

const TTL_MS = 15_000;
const presenceKey = (eventId: string) => key("presence", eventId);

type Entry = PresenceUser & { until: number };

export async function refreshPresence(eventId: string, users: PresenceUser[]): Promise<void> {
  if (users.length === 0) return;
  const until = Date.now() + TTL_MS;
  const fields = users.flatMap((u) => [u.connId, JSON.stringify({ ...u, until } satisfies Entry)]);
  const k = presenceKey(eventId);
  await redis()
    .multi()
    .hset(k, ...fields)
    .pexpire(k, TTL_MS * 2)
    .exec();
}

export async function removePresence(eventId: string, connId: string): Promise<void> {
  await redis().hdel(presenceKey(eventId), connId);
}

export async function listPresence(eventId: string): Promise<PresenceUser[]> {
  const all = await redis().hgetall(presenceKey(eventId));
  const users: PresenceUser[] = [];
  const stale: string[] = [];
  for (const [connId, json] of Object.entries(all)) {
    const { until, ...user } = JSON.parse(json) as Entry;
    if (until > Date.now()) users.push(user);
    else stale.push(connId);
  }
  if (stale.length) await redis().hdel(presenceKey(eventId), ...stale);
  return users.sort((a, b) => (a.connId < b.connId ? -1 : 1));
}
