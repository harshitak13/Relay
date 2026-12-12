// Shapes of the REST API (everything that isn't a live task edit).
import type { Access } from "./access";
import type { CatchUpFacts } from "./facts";
import type { Playbook } from "./playbook";

export interface ClubSummary {
  id: string;
  name: string;
  isAdmin: boolean;
  memberCount: number;
  openEvents: number;
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  isAdmin: boolean;
}

export interface Domain {
  id: string;
  name: string;
  color: string;
  members: { userId: string; isLead: boolean }[];
}

export interface EventSummary {
  id: string;
  clubId: string;
  name: string;
  eventDate: string;
  status: "open" | "closed";
}

export interface ClubDetail {
  id: string;
  name: string;
  /** Only club admins receive this. */
  inviteToken: string | null;
  access: Access;
  members: Member[];
  domains: Domain[];
  events: EventSummary[];
}

export interface EventDetail {
  event: EventSummary;
  club: ClubDetail;
}

/** A task that's waiting for you, on the dashboard. */
export interface MyTurn {
  eventId: string;
  eventName: string;
  taskId: string;
  title: string;
  dueDate: string | null;
}

export interface CatchUp {
  id: string;
  status: "pending" | "ready";
  lines: string[];
  source: "ai" | "template";
  facts: CatchUpFacts;
}

export interface PlaybookDetail {
  eventId: string;
  clubId: string;
  playbook: Playbook;
  lessons: string[];
  source: "ai" | "template";
}

export interface PlaybookSummary {
  eventId: string;
  eventName: string;
  eventDate: string;
}
