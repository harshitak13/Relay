import type {
  Access,
  ClubDetail,
  ClubSummary,
  Domain,
  EventSummary,
  Member,
  Names,
} from "@relay/shared";
import { clubAccess } from "../access";
import { db } from "../db";

const EVENT_COLUMNS = `id, club_id AS "clubId", name, event_date AS "eventDate", status`;

export async function listClubs(userId: string): Promise<ClubSummary[]> {
  const { rows } = await db().query<ClubSummary>(
    `SELECT c.id, c.name, m.is_admin AS "isAdmin",
            (SELECT count(*)::int FROM club_members WHERE club_id = c.id) AS "memberCount",
            (SELECT count(*)::int FROM events WHERE club_id = c.id AND status = 'open') AS "openEvents"
     FROM club_members m JOIN clubs c ON c.id = m.club_id
     WHERE m.user_id = $1 ORDER BY c.name`,
    [userId],
  );
  return rows;
}

/** Null if the club doesn't exist or this person isn't a member. */
export async function getClub(clubId: string, userId: string): Promise<ClubDetail | null> {
  const access: Access | null = await clubAccess(clubId, userId);
  if (!access) return null;
  const [club, members, domains, events] = await Promise.all([
    db().query<{ name: string; invite_token: string }>(
      "SELECT name, invite_token FROM clubs WHERE id = $1",
      [clubId],
    ),
    db().query<Member>(
      `SELECT u.id AS "userId", u.name, u.email, m.is_admin AS "isAdmin"
       FROM club_members m JOIN users u ON u.id = m.user_id
       WHERE m.club_id = $1 ORDER BY u.name, u.id`,
      [clubId],
    ),
    db().query<Domain>(
      `SELECT d.id, d.name, d.color,
              coalesce(json_agg(json_build_object('userId', m.user_id, 'isLead', m.is_lead)
                                ORDER BY m.is_lead DESC, m.user_id)
                       FILTER (WHERE m.user_id IS NOT NULL), '[]') AS members
       FROM domains d LEFT JOIN domain_members m ON m.domain_id = d.id
       WHERE d.club_id = $1 GROUP BY d.id ORDER BY d.name`,
      [clubId],
    ),
    db().query<EventSummary>(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE club_id = $1 ORDER BY event_date DESC, name`,
      [clubId],
    ),
  ]);
  const row = club.rows[0];
  if (!row) return null;
  return {
    id: clubId,
    name: row.name,
    inviteToken: access.isAdmin ? row.invite_token : null,
    access,
    members: members.rows,
    domains: domains.rows,
    events: events.rows,
  };
}

export async function getEvent(eventId: string): Promise<EventSummary | null> {
  const { rows } = await db().query<EventSummary>(
    `SELECT ${EVENT_COLUMNS} FROM events WHERE id = $1`,
    [eventId],
  );
  return rows[0] ?? null;
}

/** Turns the ids in an event's log into names. Includes people who have since left the club. */
export async function eventNames(
  eventId: string,
): Promise<{ clubId: string; eventName: string; eventDate: string; names: Names }> {
  const event = await getEvent(eventId);
  if (!event) throw new Error(`Event ${eventId} not found`);
  const [users, domains] = await Promise.all([
    db().query<{ id: string; name: string }>(
      `SELECT id, name FROM users
       WHERE id IN (SELECT actor_id FROM operations WHERE event_id = $1)`,
      [eventId],
    ),
    db().query<{ id: string; name: string }>("SELECT id, name FROM domains WHERE club_id = $1", [
      event.clubId,
    ]),
  ]);
  const toMap = (rows: { id: string; name: string }[]) =>
    Object.fromEntries(rows.map((r) => [r.id, r.name]));
  return {
    clubId: event.clubId,
    eventName: event.name,
    eventDate: event.eventDate,
    names: { users: toMap(users.rows), domains: toMap(domains.rows) },
  };
}
