"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  emptyState,
  SyncClient,
  type CursorPosition,
  type EventState,
  type OpBody,
  type PresenceUser,
  type ServerMessage,
  type SocketLike,
  type SyncStatus,
} from "@relay/shared";
import { eventStorage } from "./offline-store";

function socketUrl(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) return process.env.NEXT_PUBLIC_WS_URL;
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  // In development the page comes from Next.js on :3000 and the sockets live on :4000.
  // Behind Nginx both are the same address.
  const host = location.port === "3000" ? `${location.hostname}:4000` : location.host;
  return `${scheme}://${host}/ws`;
}

export interface LiveCursor extends CursorPosition {
  name: string;
}

interface Snapshot {
  state: EventState;
  status: SyncStatus;
  pending: number;
  confirmedSeq: number;
  hasData: boolean;
}

/** React's view of the sync engine. All the logic lives in SyncClient (packages/shared). */
export function useEventSync(
  eventId: string,
  userId: string | undefined,
  notify: (text: string) => void,
) {
  const [snapshot, setSnapshot] = useState<Snapshot>({
    state: emptyState(),
    status: "connecting",
    pending: 0,
    confirmedSeq: 0,
    hasData: false,
  });
  const [people, setPeople] = useState<PresenceUser[]>([]);
  const [cursors, setCursors] = useState<Record<string, LiveCursor>>({});
  /** connId -> which task that person is typing in. */
  const [typing, setTyping] = useState<Record<string, { name: string; taskId: string }>>({});
  const client = useRef<SyncClient | null>(null);

  useEffect(() => {
    if (!userId) return;

    const onMessage = (message: ServerMessage) => {
      if (message.t === "presence") {
        setPeople(message.users);
        // Someone who left takes their cursor with them.
        const here = new Set(message.users.map((u) => u.connId));
        const keep = <T>(all: Record<string, T>) =>
          Object.fromEntries(Object.entries(all).filter(([id]) => here.has(id)));
        setCursors(keep);
        setTyping(keep);
      } else if (message.t === "cursor") {
        const { connId, name, cursor } = message;
        setCursors(({ [connId]: _old, ...rest }) =>
          cursor ? { ...rest, [connId]: { ...cursor, name } } : rest,
        );
      } else if (message.t === "typing") {
        const { connId, name, taskId } = message;
        setTyping(({ [connId]: _old, ...rest }) =>
          taskId ? { ...rest, [connId]: { name, taskId } } : rest,
        );
      }
    };

    const sync: SyncClient = new SyncClient({
      eventId,
      userId,
      nodeId: crypto.randomUUID().slice(0, 8), // per tab: two tabs are two clocks
      newId: () => crypto.randomUUID(),
      createSocket: () => new WebSocket(socketUrl()) as unknown as SocketLike,
      storage: eventStorage(userId, eventId),
      onChange: () => {
        setSnapshot({
          state: sync.view,
          status: sync.status,
          pending: sync.pendingCount,
          confirmedSeq: sync.confirmedSeq,
          hasData: sync.hasData,
        });
        if (sync.status !== "online") {
          setPeople([]);
          setCursors({});
          setTyping({});
        }
      },
      onMessage,
      onRejected: (_op, reason) => notify(`One of your changes wasn't accepted: ${reason}`),
    });
    client.current = sync;
    void sync.start();

    const onOnline = () => sync.reconnectNow();
    const onOffline = () => sync.dropConnection();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      sync.stop();
      client.current = null;
    };
  }, [eventId, userId, notify]);

  const dispatch = useCallback(
    (body: OpBody) => {
      const problem = client.current?.dispatch(body);
      if (problem) notify(problem);
      return !problem;
    },
    [notify],
  );
  const send = useCallback<SyncClient["send"]>((message) => client.current?.send(message), []);

  return { ...snapshot, people, cursors, typing, dispatch, send };
}
