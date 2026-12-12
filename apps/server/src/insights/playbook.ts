// "Club memory": when an event closes, its log becomes a playbook.
import { buildPlaybook, playbookToLessons, type PlaybookDetail } from "@relay/shared";
import { eventNames } from "../clubs/queries";
import { db } from "../db";
import { loadState, opsBetween } from "../events/store";
import { writeLines } from "./ai";

/** The background job. Running it twice is harmless: the second insert does nothing. */
export async function writePlaybook(eventId: string): Promise<void> {
  if (await getPlaybook(eventId)) return;
  const [info, state, ops] = await Promise.all([
    eventNames(eventId),
    loadState(eventId),
    opsBetween(eventId, 0),
  ]);
  if (state.closedAt === null) return;
  const playbook = buildPlaybook({
    eventName: info.eventName,
    eventDate: info.eventDate,
    state,
    ops,
    names: info.names,
  });
  // The AI sees the measurements, not the (possibly long) task template.
  const { template, ...numbers } = playbook;
  const lines =
    template.tasks.length > 0
      ? await writeLines(
          `Write 2 to 4 lessons for the students who will run this event next year.
Each lesson is a concrete recommendation that cites the number it is based on.`,
          numbers,
          4,
        )
      : null;
  await db().query(
    `INSERT INTO playbooks (event_id, club_id, playbook, lessons, source)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id) DO NOTHING`,
    [
      eventId,
      info.clubId,
      JSON.stringify(playbook),
      JSON.stringify(lines ?? playbookToLessons(playbook)),
      lines ? "ai" : "template",
    ],
  );
}

export async function getPlaybook(eventId: string): Promise<PlaybookDetail | null> {
  const { rows } = await db().query<PlaybookDetail>(
    `SELECT event_id AS "eventId", club_id AS "clubId", playbook, lessons, source
     FROM playbooks WHERE event_id = $1`,
    [eventId],
  );
  return rows[0] ?? null;
}
