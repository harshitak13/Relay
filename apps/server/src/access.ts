// Loads who may do what. Needed for every single op, so it's cached for a few seconds and
// cleared on ALL servers the moment a club's members or roles change.
import type { Access } from "@relay/shared";
import { db } from "./db";
import { key, publish, subscribe } from "./redis";

export interface EventContext {
  clubId: string;
  access: Access;
  /** For checking that new tasks point at real domains and owners of this club. */
  clubDomainIds: Set<string>;
  clubMemberIds: Set<string>;
}

const TTL_MS = 10_000;
const cache = new Map<string, { expires: number; value: Promise<EventContext | null> }>();
const channel = () => key("access-changed");

export async function accessChanged(clubId: string): Promise<void> {
  cache.clear(); // this server right now; the others when the message arrives
  await publish(channel(), { clubId });
}

export function watchAccess(onChange: (clubId: string) => void): Promise<() => void> {
  return subscribe(channel(), (message) => {
    cache.clear();
    onChange((JSON.parse(message) as { clubId: string }).clubId);
  });
}

export async function clubAccess(clubId: string, userId: string): Promise<Access | null> {
  const { rows } = await db().query<{
    is_admin: boolean;
    domain_ids: string[];
    lead_ids: string[];
  }>(
    `SELECT is_admin,
            ARRAY(SELECT domain_id FROM domain_members d
                  WHERE d.club_id = m.club_id AND d.user_id = m.user_id) AS domain_ids,
            ARRAY(SELECT domain_id FROM domain_members d
                  WHERE d.club_id = m.club_id AND d.user_id = m.user_id AND is_lead) AS lead_ids
     FROM club_members m WHERE club_id = $1 AND user_id = $2`,
    [clubId, userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    userId,
    isAdmin: row.is_admin,
    domainIds: row.domain_ids,
    leadDomainIds: row.lead_ids,
  };
}

async function load(eventId: string, userId: string): Promise<EventContext | null> {
  const { rows } = await db().query<{
    club_id: string;
    domain_ids: string[];
    member_ids: string[];
  }>(
    `SELECT club_id,
            ARRAY(SELECT id FROM domains WHERE club_id = e.club_id) AS domain_ids,
            ARRAY(SELECT user_id FROM club_members WHERE club_id = e.club_id) AS member_ids
     FROM events e WHERE id = $1`,
    [eventId],
  );
  const event = rows[0];
  if (!event) return null;
  const access = await clubAccess(event.club_id, userId);
  if (!access) return null; // same answer as "no such event": don't reveal that it exists
  return {
    clubId: event.club_id,
    access,
    clubDomainIds: new Set(event.domain_ids),
    clubMemberIds: new Set(event.member_ids),
  };
}

/** Null if the event doesn't exist or this person isn't in its club. */
export function eventContext(eventId: string, userId: string): Promise<EventContext | null> {
  const id = `${eventId}:${userId}`;
  const hit = cache.get(id);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (cache.size > 10_000) cache.clear();
  const value = load(eventId, userId);
  cache.set(id, { expires: Date.now() + TTL_MS, value });
  value.catch(() => cache.delete(id)); // don't remember a database hiccup
  return value;
}
