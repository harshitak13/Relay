import type { ClubDetail, EventState, OpBody } from "@relay/shared";
import type { LiveCursor } from "@/lib/use-event-sync";

/** Returns false if the edit isn't allowed (the reason has been shown to the user). */
export type Dispatch = (op: OpBody) => boolean;

export interface EventViewProps {
  state: EventState;
  club: ClubDetail;
  now: number;
  selected: string | null;
  onSelect: (taskId: string | null) => void;
  dispatch: Dispatch;
  cursors: [connId: string, cursor: LiveCursor][];
  onCursor: (position: { x: number; y: number } | null) => void;
}
