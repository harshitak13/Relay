// Reading and writing the operation log in Postgres.
import pg from "pg";
import { applyOp, emptyState, type EventState, type StoredOp } from "@relay/shared";
import { db } from "../db";

export const SNAPSHOT_EVERY = 100;

interface OpRow {
  event_id: string;
  seq: number;
  op_id: string;
  actor_id: string;
  type: string;
  payload: unknown;
  hlc: string;
}

const toOp = (row: OpRow): StoredOp =>
  ({
    opId: row.op_id,
    eventId: row.event_id,
    actorId: row.actor_id,
    type: row.type,
    payload: row.payload,
    hlc: row.hlc,
    seq: row.seq,
  }) as StoredOp;

export async function opsBetween(
  eventId: string,
  afterSeq: number,
  upToSeq = Number.MAX_SAFE_INTEGER,
): Promise<StoredOp[]> {
  const { rows } = await db().query<OpRow>(
    `SELECT * FROM operations WHERE event_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq`,
    [eventId, afterSeq, upToSeq],
  );
  return rows.map(toOp);
}

/** Latest snapshot + replay of everything after it. Pass a seq to travel back in time. */
export async function loadState(
  eventId: string,
  atSeq = Number.MAX_SAFE_INTEGER,
): Promise<EventState> {
  const { rows } = await db().query<{ state: EventState }>(
    `SELECT state FROM snapshots WHERE event_id = $1 AND seq <= $2 ORDER BY seq DESC LIMIT 1`,
    [eventId, atSeq],
  );
  let state = rows[0]?.state ?? emptyState();
  for (const op of await opsBetween(eventId, state.seq, atSeq)) state = applyOp(state, op);
  return state;
}

export async function headSeq(eventId: string): Promise<number> {
  const { rows } = await db().query<{ seq: number | null }>(
    "SELECT max(seq) AS seq FROM operations WHERE event_id = $1",
    [eventId],
  );
  return rows[0]?.seq ?? 0;
}

export async function findSeqByOpId(eventId: string, opId: string): Promise<number | null> {
  const { rows } = await db().query<{ seq: number }>(
    "SELECT seq FROM operations WHERE event_id = $1 AND op_id = $2",
    [eventId, opId],
  );
  return rows[0]?.seq ?? null;
}

export async function insertOp(client: pg.PoolClient, op: StoredOp): Promise<void> {
  await client.query(
    `INSERT INTO operations (event_id, seq, op_id, actor_id, type, payload, hlc)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [op.eventId, op.seq, op.opId, op.actorId, op.type, JSON.stringify(op.payload), op.hlc],
  );
}

export const isUniqueViolation = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === "23505";

export async function saveSnapshot(eventId: string, state: EventState): Promise<void> {
  await db().query(
    `INSERT INTO snapshots (event_id, seq, state) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [eventId, state.seq, JSON.stringify(state)],
  );
}
