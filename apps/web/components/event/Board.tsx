"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  blockedTasks,
  canEditDomain,
  liveTasks,
  readyTasks,
  type BlockInfo,
  type Task,
} from "@relay/shared";
import { formatDate, formatDuration, today } from "@/lib/format";
import { useThrottle } from "@/lib/use-throttle";
import { Cursor } from "./Cursor";
import type { EventViewProps } from "./types";

const STATUS_LABEL = { todo: "To do", in_progress: "In progress", done: "Done" } as const;

export function Board(props: EventViewProps) {
  const { state, club, selected, onSelect, dispatch, cursors, onCursor } = props;
  const surface = useRef<HTMLDivElement>(null);
  const sendCursor = useThrottle(onCursor, 60);
  const blocked = useMemo(() => blockedTasks(state), [state]);
  const ready = useMemo(() => new Set(readyTasks(state).map((t) => t.id)), [state]);
  const tasks = useMemo(
    () =>
      liveTasks(state).sort(
        (a, b) =>
          Number(a.status === "done") - Number(b.status === "done") ||
          (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
          a.createdAt - b.createdAt,
      ),
    [state],
  );

  return (
    <div
      ref={surface}
      className="board"
      onPointerMove={(e) => {
        // Screens have different widths: x travels as a fraction, so it points at the same column.
        const box = surface.current!.getBoundingClientRect();
        sendCursor({ x: (e.clientX - box.left) / box.width, y: e.clientY - box.top });
      }}
      onPointerLeave={() => sendCursor(null)}
    >
      {club.domains.map((domain) => (
        <section key={domain.id} className="column" style={{ borderTopColor: domain.color }}>
          <h2>{domain.name}</h2>
          {tasks
            .filter((t) => t.domainId === domain.id)
            .map((task) => (
              <TaskCard
                key={task.id}
                {...props}
                task={task}
                block={blocked.get(task.id)}
                isReady={ready.has(task.id)}
                isSelected={selected === task.id}
              />
            ))}
          {state.closedAt === null && canEditDomain(club.access, domain.id) && (
            <AddTask
              onAdd={(title) => {
                const taskId = crypto.randomUUID();
                const ok = dispatch({
                  type: "task.create",
                  payload: {
                    taskId,
                    domainId: domain.id,
                    title,
                    description: "",
                    ownerId: null,
                    dueDate: null,
                    plannedDays: 1,
                  },
                });
                if (ok) onSelect(taskId);
              }}
            />
          )}
        </section>
      ))}
      {club.domains.length === 0 && (
        <p className="muted">This club has no domains yet. Add some on the club page first.</p>
      )}
      {cursors.map(([id, c]) => (
        <Cursor key={id} id={id} name={c.name} style={{ left: `${c.x * 100}%`, top: c.y }} />
      ))}
    </div>
  );
}

function TaskCard({
  task,
  block,
  isReady,
  isSelected,
  state,
  club,
  now,
  onSelect,
}: EventViewProps & {
  task: Task;
  block: BlockInfo | undefined;
  isReady: boolean;
  isSelected: boolean;
}) {
  const owner = club.members.find((m) => m.userId === task.ownerId);
  const overdue = task.status !== "done" && task.dueDate !== null && task.dueDate < today();
  return (
    <button
      className={`task ${task.status} ${isSelected ? "selected" : ""}`}
      aria-pressed={isSelected}
      onClick={() => onSelect(isSelected ? null : task.id)}
    >
      <span className="task-title">{task.title}</span>
      <span className="task-meta">
        <span className={`status ${task.status}`}>{STATUS_LABEL[task.status]}</span>
        {owner && <span>{owner.name}</span>}
        {task.dueDate && (
          <span className={overdue ? "overdue" : ""}>
            {overdue ? "Overdue: " : "Due "}
            {formatDate(task.dueDate)}
          </span>
        )}
      </span>
      {isReady && <span className="task-flag ready">Ready to start</span>}
      {block && (
        <span className="task-flag blocked">
          Waiting on “{state.tasks[block.waitingOn[0]!]!.title}”
          {block.waitingOn.length > 1 && ` and ${block.waitingOn.length - 1} more`},{" "}
          {formatDuration(now - block.since)}
        </span>
      )}
    </button>
  );
}

function AddTask({ onAdd }: { onAdd: (title: string) => void }) {
  const [title, setTitle] = useState("");
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    onAdd(title.trim());
    setTitle("");
  }
  return (
    <form onSubmit={onSubmit}>
      <input
        aria-label="New task"
        placeholder="Add a task"
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
      />
    </form>
  );
}
