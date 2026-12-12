// Clubs, domains, members and invites. These change rarely and need no offline support, so
// they're ordinary REST + SQL, unlike tasks.
import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import {
  applyOp,
  cloneOps,
  emptyState,
  HybridClock,
  isDateString,
  isUuid,
  type Access,
  type ClubDetail,
  type PlaybookSummary,
  type StoredOp,
} from "@relay/shared";
import { accessChanged, clubAccess } from "../access";
import { requireAuth } from "../auth/middleware";
import { config } from "../config";
import { db, transaction } from "../db";
import { insertOp, isUniqueViolation, saveSnapshot } from "../events/store";
import { body, booleanField, HttpError, idParam, notFound, textField } from "../http";
import { getPlaybook } from "../insights/playbook";
import { getClub, listClubs } from "./queries";

export const clubRouter = Router();
export const inviteRouter = Router();
clubRouter.use(requireAuth);
inviteRouter.use(requireAuth);

const COLORS = ["#3e63dd", "#d6409f", "#f76b15", "#30a46c", "#8e4ec6", "#0797b9", "#e5484d"];
const MAX_DOMAINS = 30;
const newToken = () => randomBytes(18).toString("base64url");
const userId = (req: Request) => req.auth!.sub;

/** Outsiders get a 404, so they can't find out which clubs exist. */
async function member(req: Request): Promise<{ clubId: string; access: Access }> {
  const clubId = idParam(req);
  const access = await clubAccess(clubId, userId(req));
  if (!access) throw notFound();
  return { clubId, access };
}
async function admin(req: Request): Promise<string> {
  const { clubId, access } = await member(req);
  if (!access.isAdmin) throw new HttpError(403, "Only a club admin can do that");
  return clubId;
}
async function club(clubId: string, req: Request): Promise<ClubDetail> {
  const detail = await getClub(clubId, userId(req));
  if (!detail) throw notFound();
  return detail;
}

clubRouter.get("/", async (req, res) => {
  res.json(await listClubs(userId(req)));
});

clubRouter.post("/", async (req, res) => {
  const name = textField(req, "name");
  const raw = body(req).domains;
  const domains = [
    ...new Set(
      (Array.isArray(raw) ? raw : [])
        .filter((d): d is string => typeof d === "string")
        .map((d) => d.trim().slice(0, 40))
        .filter(Boolean),
    ),
  ].slice(0, MAX_DOMAINS);

  // One transaction: a club without its admin would be a club nobody can ever manage.
  const clubId = await transaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO clubs (name, invite_token) VALUES ($1, $2) RETURNING id",
      [name, newToken()],
    );
    const id = rows[0]!.id;
    await client.query(
      "INSERT INTO club_members (club_id, user_id, is_admin) VALUES ($1, $2, true)",
      [id, userId(req)],
    );
    for (const [i, domain] of domains.entries()) {
      await client.query("INSERT INTO domains (club_id, name, color) VALUES ($1, $2, $3)", [
        id,
        domain,
        COLORS[i % COLORS.length],
      ]);
    }
    return id;
  });
  res.status(201).json(await club(clubId, req));
});

clubRouter.get("/:id", async (req, res) => {
  res.json(await club(idParam(req), req));
});

clubRouter.post("/:id/domains", async (req, res) => {
  const clubId = await admin(req);
  const name = textField(req, "name", 40);
  const { rows } = await db().query<{ count: number }>(
    "SELECT count(*) AS count FROM domains WHERE club_id = $1",
    [clubId],
  );
  const count = rows[0]!.count;
  if (count >= MAX_DOMAINS) throw new HttpError(400, "That's too many domains");
  try {
    await db().query("INSERT INTO domains (club_id, name, color) VALUES ($1, $2, $3)", [
      clubId,
      name,
      COLORS[count % COLORS.length],
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, "There's already a domain called that");
    throw err;
  }
  await accessChanged(clubId);
  res.status(201).json(await club(clubId, req));
});

/** Admins manage everyone. A domain lead can add and remove regular members of their domain. */
async function domainManager(req: Request) {
  const { clubId, access } = await member(req);
  const domainId = idParam(req, "domainId");
  const targetId = idParam(req, "userId");
  if (!access.isAdmin && !access.leadDomainIds.includes(domainId)) {
    throw new HttpError(403, "Only a club admin or this domain's lead can do that");
  }
  if (!access.isAdmin) {
    const target = await clubAccess(clubId, targetId);
    if (target?.leadDomainIds.includes(domainId)) {
      throw new HttpError(403, "Only a club admin can change a lead");
    }
  }
  return { clubId, domainId, targetId, access };
}

clubRouter.put("/:id/domains/:domainId/members/:userId", async (req, res) => {
  const { clubId, domainId, targetId, access } = await domainManager(req);
  const isLead = booleanField(req, "isLead");
  if (isLead && !access.isAdmin) throw new HttpError(403, "Only a club admin can choose leads");
  // Selecting FROM both tables means nothing is inserted unless the domain and the person
  // really belong to THIS club.
  const { rowCount } = await db().query(
    `INSERT INTO domain_members (domain_id, club_id, user_id, is_lead)
     SELECT d.id, d.club_id, m.user_id, $4
     FROM domains d JOIN club_members m ON m.club_id = d.club_id
     WHERE d.id = $1 AND d.club_id = $2 AND m.user_id = $3
     ON CONFLICT (domain_id, user_id) DO UPDATE SET is_lead = excluded.is_lead`,
    [domainId, clubId, targetId, isLead],
  );
  if (!rowCount) throw notFound();
  await accessChanged(clubId);
  res.json(await club(clubId, req));
});

clubRouter.delete("/:id/domains/:domainId/members/:userId", async (req, res) => {
  const { clubId, domainId, targetId } = await domainManager(req);
  await db().query(
    "DELETE FROM domain_members WHERE domain_id = $1 AND club_id = $2 AND user_id = $3",
    [domainId, clubId, targetId],
  );
  await accessChanged(clubId);
  res.json(await club(clubId, req));
});

/** Runs a membership change, but undoes it if the club would be left without any admin. */
async function changeMembers(clubId: string, sql: string, params: unknown[]): Promise<void> {
  await transaction(async (client) => {
    // Lock the club row first. Otherwise two admins removing each other at the same moment
    // would both see "there's still another admin".
    await client.query("SELECT 1 FROM clubs WHERE id = $1 FOR UPDATE", [clubId]);
    const { rowCount } = await client.query(sql, params);
    if (!rowCount) throw notFound();
    const admins = await client.query(
      "SELECT 1 FROM club_members WHERE club_id = $1 AND is_admin LIMIT 1",
      [clubId],
    );
    if (!admins.rowCount) throw new HttpError(409, "A club needs at least one admin");
  });
  await accessChanged(clubId);
}

clubRouter.patch("/:id/members/:userId", async (req, res) => {
  const clubId = await admin(req);
  await changeMembers(
    clubId,
    "UPDATE club_members SET is_admin = $3 WHERE club_id = $1 AND user_id = $2",
    [clubId, idParam(req, "userId"), booleanField(req, "isAdmin")],
  );
  res.json(await club(clubId, req));
});

/** Admins can remove anyone; everyone can remove themselves (leave). */
clubRouter.delete("/:id/members/:userId", async (req, res) => {
  const { clubId, access } = await member(req);
  const targetId = idParam(req, "userId");
  if (!access.isAdmin && targetId !== userId(req)) {
    throw new HttpError(403, "Only a club admin can do that");
  }
  await changeMembers(clubId, "DELETE FROM club_members WHERE club_id = $1 AND user_id = $2", [
    clubId,
    targetId,
  ]);
  res.status(204).end();
});

clubRouter.post("/:id/invite", async (req, res) => {
  const clubId = await admin(req);
  await db().query("UPDATE clubs SET invite_token = $2 WHERE id = $1", [clubId, newToken()]);
  res.json(await club(clubId, req));
});

clubRouter.get("/:id/playbooks", async (req, res) => {
  const { clubId } = await member(req);
  const { rows } = await db().query<PlaybookSummary>(
    `SELECT e.id AS "eventId", e.name AS "eventName", e.event_date AS "eventDate"
     FROM playbooks p JOIN events e ON e.id = p.event_id
     WHERE p.club_id = $1 ORDER BY e.event_date DESC`,
    [clubId],
  );
  res.json(rows);
});

clubRouter.post("/:id/events", async (req, res) => {
  const { clubId, access } = await member(req);
  if (!access.isAdmin && access.leadDomainIds.length === 0) {
    throw new HttpError(403, "Only admins and domain leads can create events");
  }
  const name = textField(req, "name");
  const { eventDate, fromEventId } = body(req);
  if (!isDateString(eventDate)) throw new HttpError(400, "eventDate must be a date");

  let template: StoredOp[] = [];
  const eventId = randomUUID();
  if (fromEventId !== undefined) {
    const source = isUuid(fromEventId) ? await getPlaybook(fromEventId) : null;
    if (source?.clubId !== clubId) throw notFound();
    const clock = new HybridClock(config().nodeId);
    template = cloneOps(source.playbook, eventDate, randomUUID).map((op, i) => ({
      ...op,
      opId: randomUUID(),
      eventId,
      actorId: userId(req),
      hlc: clock.tick(),
      seq: i + 1,
    }));
  }
  // The new event isn't visible to anyone until COMMIT, so nobody can own it yet, and writing
  // its first ops directly (without going through an owner) is safe.
  await transaction(async (client) => {
    await client.query(
      "INSERT INTO events (id, club_id, name, event_date, created_by) VALUES ($1, $2, $3, $4, $5)",
      [eventId, clubId, name, eventDate, userId(req)],
    );
    for (const op of template) await insertOp(client, op);
  });
  if (template.length) await saveSnapshot(eventId, template.reduce(applyOp, emptyState()));
  res.status(201).json({ id: eventId });
});

async function clubByInvite(req: Request): Promise<{ id: string; name: string }> {
  const { rows } = await db().query<{ id: string; name: string }>(
    "SELECT id, name FROM clubs WHERE invite_token = $1",
    [req.params.token],
  );
  if (!rows[0]) throw new HttpError(404, "This invite link is no longer valid");
  return rows[0];
}

inviteRouter.get("/:token", async (req, res) => {
  res.json({ clubName: (await clubByInvite(req)).name });
});

inviteRouter.post("/:token", async (req, res) => {
  const { id } = await clubByInvite(req);
  await db().query(
    "INSERT INTO club_members (club_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [id, userId(req)],
  );
  await accessChanged(id);
  res.json({ clubId: id });
});
