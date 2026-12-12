"use client";

import { useState } from "react";
import {
  canDeleteIn,
  canEditDomain,
  liveHandoffs,
  liveTasks,
  wouldCreateCycle,
  type ClubDetail,
  type EventState,
  type Task,
  type TaskFields,
} from "@relay/shared";
import type { Dispatch } from "./types";

export function TaskPanel({
  task,
  state,
  club,
  readOnly,
  closed,
  typingNames,
  onTyping,
  onSelect,
  dispatch,
}: {
  task: Task;
  state: EventState;
  club: ClubDetail;
  readOnly: boolean;
  closed: boolean;
  typingNames: string[];
  onTyping: (typing: boolean) => void;
  onSelect: (taskId: string | null) => void;
  dispatch: Dispatch;
}) {
  const update = (fields: Partial<TaskFields>) =>
    dispatch({ type: "task.update", payload: { taskId: task.id, fields } });
  const domainName = (id: string) => club.domains.find((d) => d.id === id)?.name ?? "";
  const label = (t: Task) => `${domainName(t.domainId)}: ${t.title}`;

  const handoffs = liveHandoffs(state);
  const upstream = handoffs.filter((h) => h.toTaskId === task.id);
  const downstream = handoffs.filter((h) => h.fromTaskId === task.id);
  const canLink = (other: Task) =>
    !closed &&
    (canEditDomain(club.access, task.domainId) || canEditDomain(club.access, other.domainId));
  // Only offer links that are possible: ones that would create a loop aren't in the list.
  const options = liveTasks(state).filter(
    (t) =>
      !upstream.some((h) => h.fromTaskId === t.id) &&
      canLink(t) &&
      !wouldCreateCycle(state, t.id, task.id),
  );

  return (
    <aside className="panel">
      <div className="panel-top">
        <span className="muted">{domainName(task.domainId)}</span>
        <button className="link" onClick={() => onSelect(null)}>
          Close
        </button>
      </div>
      {typingNames.length > 0 && (
        <p className="typing">{[...new Set(typingNames)].join(", ")} typing…</p>
      )}

      <label>
        Title
        <DraftField
          value={task.title}
          disabled={readOnly}
          maxLength={200}
          onTyping={onTyping}
          onCommit={(title) => title.trim() && update({ title: title.trim() })}
        />
      </label>
      <div className="row">
        <label>
          Status
          <select
            value={task.status}
            disabled={readOnly}
            onChange={(e) => update({ status: e.target.value as TaskFields["status"] })}
          >
            <option value="todo">To do</option>
            <option value="in_progress">In progress</option>
            <option value="done">Done</option>
          </select>
        </label>
        <label>
          Owner
          <select
            value={task.ownerId ?? ""}
            disabled={readOnly}
            onChange={(e) => update({ ownerId: e.target.value || null })}
          >
            <option value="">Nobody</option>
            {task.ownerId && !club.members.some((m) => m.userId === task.ownerId) && (
              <option value={task.ownerId}>Former member</option>
            )}
            {club.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="row">
        <label>
          Due date
          <DraftField
            type="date"
            value={task.dueDate ?? ""}
            disabled={readOnly}
            onCommit={(dueDate) => update({ dueDate: dueDate || null })}
          />
        </label>
        <label>
          Days of work
          <DraftField
            type="number"
            value={String(task.plannedDays)}
            disabled={readOnly}
            onCommit={(days) => {
              const plannedDays = Number(days);
              if (plannedDays > 0 && plannedDays <= 365) update({ plannedDays });
            }}
          />
        </label>
      </div>
      <label>
        Notes
        <DraftField
          multiline
          value={task.description}
          disabled={readOnly}
          maxLength={5000}
          onTyping={onTyping}
          onCommit={(description) => update({ description })}
        />
      </label>

      <h3>Waits for</h3>
      {upstream.length === 0 && <p className="muted">Nothing. It can start any time.</p>}
      <ul className="plain-list">
        {upstream.map((h) => {
          const other = state.tasks[h.fromTaskId]!;
          return (
            <li key={other.id}>
              <button className="link" onClick={() => onSelect(other.id)}>
                {other.status === "done" ? "✓ " : ""}
                {label(other)}
              </button>
              {canLink(other) && (
                <button
                  className="link"
                  aria-label={`Stop waiting for ${other.title}`}
                  onClick={() =>
                    dispatch({
                      type: "handoff.remove",
                      payload: { fromTaskId: other.id, toTaskId: task.id },
                    })
                  }
                >
                  ✕
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {options.length > 0 && (
        <select
          aria-label="Add something this task waits for"
          value=""
          onChange={(e) =>
            dispatch({
              type: "handoff.add",
              payload: { fromTaskId: e.target.value, toTaskId: task.id },
            })
          }
        >
          <option value="">Add a task to wait for…</option>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {label(t)}
            </option>
          ))}
        </select>
      )}
      {downstream.length > 0 && (
        <>
          <h3>Waiting for this</h3>
          <ul className="plain-list">
            {downstream.map((h) => (
              <li key={h.toTaskId}>
                <button className="link" onClick={() => onSelect(h.toTaskId)}>
                  {label(state.tasks[h.toTaskId]!)}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {!closed && canDeleteIn(club.access, task.domainId) && (
        <button
          className="link danger"
          onClick={() => {
            if (confirm(`Delete “${task.title}” for everyone?`)) {
              dispatch({ type: "task.delete", payload: { taskId: task.id } });
            }
          }}
        >
          Delete task
        </button>
      )}
    </aside>
  );
}

/**
 * An input that keeps what you're typing to itself until you leave the field. Otherwise every
 * keystroke would be an op in the permanent log, and someone else's edit arriving mid-word
 * would replace your text under your fingers.
 */
function DraftField({
  value,
  onCommit,
  onTyping,
  multiline,
  ...rest
}: {
  value: string;
  onCommit: (value: string) => void;
  onTyping?: (typing: boolean) => void;
  multiline?: boolean;
  type?: string;
  disabled?: boolean;
  maxLength?: number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const common = {
    ...rest,
    value: draft ?? value,
    onChange: (e: { target: { value: string } }) => {
      if (draft === null) onTyping?.(true);
      setDraft(e.target.value);
    },
    onBlur: () => {
      if (draft === null) return;
      onTyping?.(false);
      setDraft(null);
      if (draft !== value) onCommit(draft);
    },
  };
  if (multiline) return <textarea rows={4} {...common} />;
  return (
    <input
      {...common}
      {...(rest.type === "number" ? { min: 0.5, max: 365, step: 0.5 } : {})}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}
