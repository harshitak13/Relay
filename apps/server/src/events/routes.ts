import { randomUUID } from "node:crypto";
import { Router } from "express";
import { encodeHlc, readyTasks, type EventDetail, type MyTurn } from "@relay/shared";
import { eventContext } from "../access";
import { requireAuth } from "../auth/middleware";
import { submitOp } from "../cluster/router";
import { getClub, getEvent } from "../clubs/queries";
import { config } from "../config";
import { db } from "../db";
import { HttpError, idParam, notFound } from "../http";
import { getCatchUp, startCatchUp } from "../insights/catchup";
import { getPlaybook } from "../insights/playbook";
import { enqueue } from "../insights/queue";
import { loadState } from "./store";

export const eventRouter = Router();
eventRouter.use(requireAuth);

/** Tasks that are waiting for this person, across all their open events. */
eventRouter.get("/my-turn", async (req, res) => {
  const userId = req.auth!.sub;
  const { rows } = await db().query<{ id: string; name: string }>(
    `SELECT e.id, e.name FROM events e JOIN club_members m ON m.club_id = e.club_id
     WHERE m.user_id = $1 AND e.status = 'open' ORDER BY e.event_date LIMIT 20`,
    [userId],
  );
  const turns = await Promise.all(
    rows.map(async (event): Promise<MyTurn[]> => {
      const [context, state] = await Promise.all([
        eventContext(event.id, userId),
        loadState(event.id),
      ]);
      return readyTasks(state)
        .filter(
          (t) =>
            t.ownerId === userId ||
            (t.ownerId === null && context?.access.domainIds.includes(t.domainId)),
        )
        .map((t) => ({
          eventId: event.id,
          eventName: event.name,
          taskId: t.id,
          title: t.title,
          dueDate: t.dueDate,
        }));
    }),
  );
  res.json(turns.flat());
});

eventRouter.get("/catchups/:id", async (req, res) => {
  const catchUp = await getCatchUp(idParam(req), req.auth!.sub);
  if (!catchUp) throw notFound();
  res.json(catchUp);
});

eventRouter.get("/:id", async (req, res) => {
  const event = await getEvent(idParam(req));
  const club = event && (await getClub(event.clubId, req.auth!.sub));
  if (!club) throw notFound();
  res.json({ event, club } satisfies EventDetail);
});

eventRouter.post("/:id/catchup", async (req, res) => {
  const eventId = idParam(req);
  if (!(await eventContext(eventId, req.auth!.sub))) throw notFound();
  res.json(await startCatchUp(eventId, req.auth!.sub));
});

/** Closing is an op like any other: it gets a seq, and everyone watching sees it live. */
eventRouter.post("/:id/close", async (req, res) => {
  const eventId = idParam(req);
  const context = await eventContext(eventId, req.auth!.sub);
  if (!context) throw notFound();
  if (!context.access.isAdmin) throw new HttpError(403, "Only a club admin can close an event");
  const result = await submitOp({
    opId: randomUUID(),
    eventId,
    actorId: req.auth!.sub,
    hlc: encodeHlc(Date.now(), 0, config().nodeId),
    type: "event.close",
    payload: {},
  });
  if (!result.ok) throw new HttpError(result.retry ? 503 : 409, result.error);
  res.status(204).end();
});

eventRouter.get("/:id/playbook", async (req, res) => {
  const eventId = idParam(req);
  if (!(await eventContext(eventId, req.auth!.sub))) throw notFound();
  const playbook = await getPlaybook(eventId);
  if (!playbook) {
    if ((await getEvent(eventId))?.status !== "closed") throw notFound();
    // Closed but no playbook yet: normally it's being written right now. If the server crashed
    // between closing and queueing the job, asking again here repairs that.
    await enqueue("playbook", eventId);
    res.status(202).json(null);
    return;
  }
  res.json(playbook);
});
