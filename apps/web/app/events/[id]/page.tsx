"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canEditDomain, liveTasks, readyTasks, type EventDetail, type View } from "@relay/shared";
import { Board } from "@/components/event/Board";
import { CatchUpCard } from "@/components/event/CatchUpCard";
import { StuckMap } from "@/components/event/StuckMap";
import { TaskPanel } from "@/components/event/TaskPanel";
import { api, ApiRequestError, errorMessage } from "@/lib/api";
import { colorFor, formatDate } from "@/lib/format";
import { loadDetail, saveDetail } from "@/lib/offline-store";
import { useEventSync } from "@/lib/use-event-sync";
import { useUser } from "@/lib/use-user";

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const user = useUser();
  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("board");
  const [selected, setSelected] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const nextToast = useRef(0);
  const notify = useCallback((text: string) => {
    const toast = { id: nextToast.current++, text };
    setToasts((all) => [...all.slice(-3), toast]);
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== toast.id)), 7_000);
  }, []);

  const sync = useEventSync(id, user?.id, notify);
  const { state, status, dispatch, send } = sync;

  // Who's in the club rarely changes, so it's fetched rather than synced: on arrival and again
  // after every reconnect. The last copy is kept for opening the page offline.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    api.event(id).then(
      (detail) => {
        if (!cancelled) setDetail(detail);
        void saveDetail(user.id, detail);
      },
      async (err: unknown) => {
        const refused = err instanceof ApiRequestError && err.status < 500;
        const saved = refused ? undefined : await loadDetail(user.id, id);
        if (cancelled) return;
        if (saved) setDetail((current) => current ?? saved);
        else setError(errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user, id, status]);

  // "Waiting for 2 days" has to keep counting while nobody touches anything.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setSelected(new URLSearchParams(location.search).get("task"));
  }, []);

  // "It's your turn!" the moment the last thing you were waiting for is finished.
  const access = detail?.club.access;
  const knownReady = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!access || !sync.hasData) return;
    const ready = readyTasks(state);
    for (const task of knownReady.current ? ready : []) {
      const mine =
        task.ownerId === access.userId ||
        (task.ownerId === null && access.domainIds.includes(task.domainId));
      if (mine && !knownReady.current!.has(task.id)) notify(`Your turn: “${task.title}”`);
    }
    knownReady.current = new Set(ready.map((t) => t.id));
  }, [state, sync.hasData, access, notify]);

  const sendCursor = useCallback(
    (cursor: { x: number; y: number } | null) =>
      send({ t: "cursor", cursor: cursor && { view, ...cursor } }),
    [send, view],
  );
  const cursors = useMemo(
    () => Object.entries(sync.cursors).filter(([, c]) => c.view === view),
    [sync.cursors, view],
  );

  async function closeEvent() {
    if (
      !confirm(
        "Close this event? Nobody can edit it afterwards, and its playbook is created. This can't be undone.",
      )
    ) {
      return;
    }
    setClosing(true);
    try {
      await api.closeEvent(id);
      router.push(`/events/${id}/playbook`);
    } catch (err) {
      notify(errorMessage(err));
      setClosing(false);
    }
  }

  if (status === "denied" || (error && !detail)) {
    return (
      <main className="page">
        <p className="form-error">{error ?? "You don't have access to this event."}</p>
        <Link href="/dashboard">Back to your clubs</Link>
      </main>
    );
  }
  if (!user || !detail || !sync.hasData) return <main className="page muted">Loading…</main>;

  const { event, club } = detail;
  const closed = state.closedAt !== null;
  const task = selected ? state.tasks[selected] : undefined;
  // One bubble per person, even if they have three tabs open.
  const people = [...new Map(sync.people.map((p) => [p.userId, p])).values()];
  const tasks = liveTasks(state);
  const viewProps = {
    state,
    club,
    now,
    selected,
    onSelect: setSelected,
    dispatch,
    cursors,
    onCursor: sendCursor,
  };

  return (
    <div className="event">
      <header className="event-header">
        <div>
          <Link href={`/clubs/${club.id}`} className="muted">
            ← {club.name}
          </Link>
          <h1>{event.name}</h1>
          <span className="muted">
            {formatDate(event.eventDate)}, {tasks.filter((t) => t.status === "done").length} of{" "}
            {tasks.length} tasks done
          </span>
        </div>
        <div className="event-tools">
          <span className="avatars">
            {people.map((p) => (
              <span
                key={p.userId}
                className="avatar"
                style={{ background: colorFor(p.userId) }}
                title={p.userId === user.id ? `${p.name} (you)` : p.name}
              >
                {p.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
          </span>
          <SyncStatusPill status={status} pending={sync.pending} />
          <div className="tabs" role="tablist">
            {(["board", "map"] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>
                {v === "board" ? "Board" : "Stuck map"}
              </button>
            ))}
          </div>
          {closed ? (
            <Link className="button" href={`/events/${id}/playbook`}>
              Playbook
            </Link>
          ) : (
            club.access.isAdmin && (
              <button
                className="secondary small"
                disabled={closing || status !== "online"}
                onClick={() => void closeEvent()}
              >
                Close event
              </button>
            )
          )}
        </div>
      </header>

      <CatchUpCard
        eventId={id}
        online={status === "online"}
        confirmedSeq={sync.confirmedSeq}
        send={send}
      />
      {closed && <p className="notice">This event is closed, so it&apos;s read-only.</p>}

      <div className="event-body">
        {view === "board" ? <Board {...viewProps} /> : <StuckMap {...viewProps} />}
        {task && !task.deleted && (
          <TaskPanel
            key={task.id}
            task={task}
            state={state}
            club={club}
            readOnly={closed || !canEditDomain(club.access, task.domainId)}
            closed={closed}
            typingNames={Object.values(sync.typing)
              .filter((t) => t.taskId === task.id)
              .map((t) => t.name)}
            onTyping={(typing) => send({ t: "typing", taskId: typing ? task.id : null })}
            onSelect={setSelected}
            dispatch={dispatch}
          />
        )}
      </div>

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function SyncStatusPill({ status, pending }: { status: string; pending: number }) {
  const waiting = pending > 0 ? `, ${pending} edit${pending === 1 ? "" : "s"} waiting` : "";
  if (status === "online") {
    return <span className="pill live">{pending > 0 ? "Saving…" : "Live"}</span>;
  }
  return (
    <span className="pill offline">
      {status === "connecting" ? "Connecting" : "Offline"}
      {waiting}
    </span>
  );
}
