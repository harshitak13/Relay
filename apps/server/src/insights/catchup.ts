// "Catch me up": what changed in this event since this person last looked?
import { buildFacts, factsToLines, type CatchUp, type CatchUpFacts } from "@relay/shared";
import { eventContext } from "../access";
import { eventNames } from "../clubs/queries";
import { config } from "../config";
import { db } from "../db";
import { headSeq, loadState, opsBetween } from "../events/store";
import { writeLines } from "./ai";
import { enqueue } from "./queue";

interface Row {
  id: string;
  status: "pending" | "ready";
  lines: string[];
  source: "ai" | "template";
  facts: CatchUpFacts;
}
const COLUMNS = "id, status, lines, source, facts";

/** Null = nothing to report: first visit, or nobody else changed anything. */
export async function startCatchUp(eventId: string, userId: string): Promise<CatchUp | null> {
  const context = await eventContext(eventId, userId);
  if (!context) return null;
  const { rows: cursors } = await db().query<{ last_seen_seq: number }>(
    "SELECT last_seen_seq FROM event_cursors WHERE user_id = $1 AND event_id = $2",
    [userId, eventId],
  );
  const from = cursors[0]?.last_seen_seq;
  const to = await headSeq(eventId);
  if (from === undefined || from >= to) return null;

  const [before, ops, info] = await Promise.all([
    loadState(eventId, from),
    opsBetween(eventId, from, to),
    eventNames(eventId),
  ]);
  const facts = buildFacts({
    eventName: info.eventName,
    before,
    ops,
    me: { userId, domainIds: context.access.domainIds },
    names: info.names,
    now: Date.now(),
  });
  if (facts.changeCount === 0) return null;

  // The plain summary is stored right away, so there's something to read immediately. With AI
  // enabled, a background job replaces it a few seconds later.
  const { rows } = await db().query<Row>(
    `INSERT INTO catchups (user_id, event_id, from_seq, to_seq, facts, lines, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, event_id, from_seq, to_seq) DO NOTHING RETURNING ${COLUMNS}`,
    [
      userId,
      eventId,
      from,
      to,
      JSON.stringify(facts),
      JSON.stringify(factsToLines(facts)),
      config().aiEnabled ? "pending" : "ready",
    ],
  );
  if (rows[0]) {
    if (rows[0].status === "pending") await enqueue("catchup", rows[0].id);
    return rows[0];
  }
  const cached = await db().query<Row>(
    `SELECT ${COLUMNS} FROM catchups
     WHERE user_id = $1 AND event_id = $2 AND from_seq = $3 AND to_seq = $4`,
    [userId, eventId, from, to],
  );
  return cached.rows[0] ?? null;
}

export async function getCatchUp(id: string, userId: string): Promise<CatchUp | null> {
  const { rows } = await db().query<Row>(
    `SELECT ${COLUMNS} FROM catchups WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  return rows[0] ?? null;
}

/** The background job. */
export async function writeCatchUp(id: string): Promise<void> {
  const { rows } = await db().query<Row>(`SELECT ${COLUMNS} FROM catchups WHERE id = $1`, [id]);
  if (!rows[0] || rows[0].status === "ready") return;
  const lines = await writeLines(
    `Write at most 3 lines telling this person ("you") what changed while they were away.
Most important first: what is now their turn, then what is blocking them, then everything else.`,
    rows[0].facts,
    3,
  );
  await db().query("UPDATE catchups SET status = 'ready', lines = $2, source = $3 WHERE id = $1", [
    id,
    JSON.stringify(lines ?? rows[0].lines),
    lines ? "ai" : "template",
  ]);
}
