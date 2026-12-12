// Role-based access control. One function, used by the server to ENFORCE and by the UI to hide
// buttons that wouldn't work.
import type { Op } from "./ops";
import type { EventState } from "./state";

export interface Access {
  userId: string;
  isAdmin: boolean;
  /** Domains this person belongs to (as lead or regular member). */
  domainIds: string[];
  leadDomainIds: string[];
}

export const canEditDomain = (access: Access, domainId: string) =>
  access.isAdmin || access.domainIds.includes(domainId);

export const canDeleteIn = (access: Access, domainId: string) =>
  access.isAdmin || access.leadDomainIds.includes(domainId);

/** Returns why this person may not do this, or null if they may. */
export function checkAccess(state: EventState, op: Op, access: Access): string | null {
  if (access.isAdmin) return null;
  const domainOf = (taskId: string) => state.tasks[taskId]?.domainId ?? "";
  switch (op.type) {
    case "task.create":
      return canEditDomain(access, op.payload.domainId)
        ? null
        : "You can only add tasks to your own domain";
    case "task.update":
      return canEditDomain(access, domainOf(op.payload.taskId))
        ? null
        : "Only this domain's members can edit its tasks";
    case "task.delete":
      return canDeleteIn(access, domainOf(op.payload.taskId))
        ? null
        : "Only a domain lead can delete tasks";
    case "handoff.add":
    case "handoff.remove":
      // A handoff links two domains, so either side may draw it.
      return canEditDomain(access, domainOf(op.payload.fromTaskId)) ||
        canEditDomain(access, domainOf(op.payload.toTaskId))
        ? null
        : "You can only link tasks that involve your domain";
    case "event.close":
      return "Only a club admin can close an event";
  }
}
