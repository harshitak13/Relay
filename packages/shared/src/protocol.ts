// Messages on the WebSocket. JSON, discriminated by `t`.
import type { Op, StoredOp } from "./ops";
import type { EventState } from "./state";

export interface PresenceUser {
  connId: string;
  userId: string;
  name: string;
}

export type View = "board" | "map";
export interface CursorPosition {
  view: View;
  x: number;
  y: number;
}

export type ClientMessage =
  /** Join an event. "I already have everything up to lastSeenSeq." Also used to fill gaps. */
  | { t: "join"; eventId: string; lastSeenSeq: number }
  | { t: "op"; op: Op }
  | { t: "cursor"; cursor: CursorPosition | null }
  | { t: "typing"; taskId: string | null }
  /** The user has actually looked at the screen with everything up to seq on it. */
  | { t: "seen"; seq: number };

export type ServerMessage =
  | {
      t: "welcome";
      connId: string;
      serverTime: number;
      /** Either the missing ops, or the whole state if the client is new or far behind. */
      ops?: StoredOp[];
      state?: EventState;
    }
  | { t: "ops"; ops: StoredOp[] }
  | { t: "ack"; opId: string; seq: number }
  /** retry = temporary trouble (e.g. failover in progress); otherwise the op is refused. */
  | { t: "nack"; opId: string; error: string; retry: boolean }
  /** Sent every few seconds: a heartbeat, and a way to notice a missed final op. */
  | { t: "head"; seq: number }
  | { t: "presence"; users: PresenceUser[] }
  | { t: "cursor"; connId: string; name: string; cursor: CursorPosition | null }
  | { t: "typing"; connId: string; name: string; taskId: string | null }
  | { t: "denied"; error: string };
