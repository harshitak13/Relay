"use client";

import { useMemo } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  ViewportPortal,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  blockedTasks,
  criticalPath,
  liveHandoffs,
  liveTasks,
  readyTasks,
  taskDepths,
  type Task,
} from "@relay/shared";
import { formatDuration } from "@/lib/format";
import { useThrottle } from "@/lib/use-throttle";
import { Cursor } from "./Cursor";
import type { EventViewProps } from "./types";

type TaskNode = Node<
  {
    task: Task;
    domain: string;
    color: string;
    waited: string | null;
    isReady: boolean;
    isCritical: boolean;
  },
  "task"
>;

const nodeTypes = { task: TaskNodeView };
const COLUMN = 290;
const ROW = 120;

export function StuckMap(props: EventViewProps) {
  return (
    <ReactFlowProvider>
      <HandoffGraph {...props} />
    </ReactFlowProvider>
  );
}

function HandoffGraph({
  state,
  club,
  now,
  selected,
  onSelect,
  dispatch,
  cursors,
  onCursor,
}: EventViewProps) {
  const { screenToFlowPosition } = useReactFlow();
  const sendCursor = useThrottle(onCursor, 60);
  const domains = useMemo(() => new Map(club.domains.map((d) => [d.id, d])), [club.domains]);

  const { nodes, edges, stuck, path } = useMemo(() => {
    const blocked = blockedTasks(state);
    const path = criticalPath(state);
    const critical = new Set(path.taskIds);
    const ready = new Set(readyTasks(state).map((t) => t.id));
    const depths = taskDepths(state);

    // Layout: the column is how many handoffs deep a task is, so work flows left to right.
    const rows: number[] = [];
    const nodes = liveTasks(state)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((task): TaskNode => {
        const depth = depths.get(task.id) ?? 0;
        const row = (rows[depth] = (rows[depth] ?? -1) + 1);
        const block = blocked.get(task.id);
        return {
          id: task.id,
          type: "task",
          position: { x: depth * COLUMN, y: row * ROW },
          selected: selected === task.id,
          data: {
            task,
            domain: domains.get(task.domainId)?.name ?? "",
            color: domains.get(task.domainId)?.color ?? "#999",
            waited: block ? formatDuration(now - block.since) : null,
            isReady: ready.has(task.id),
            isCritical: critical.has(task.id),
          },
        };
      });

    const edges = liveHandoffs(state).map((h): Edge => {
      const isBlocking = blocked.get(h.toTaskId)?.waitingOn.includes(h.fromTaskId) ?? false;
      const at = path.taskIds.indexOf(h.fromTaskId);
      const isCritical = at >= 0 && path.taskIds[at + 1] === h.toTaskId;
      const stroke = isBlocking ? "#e5484d" : "#b0b4ba";
      return {
        id: `${h.fromTaskId}>${h.toTaskId}`,
        source: h.fromTaskId,
        target: h.toTaskId,
        animated: isBlocking,
        className: isBlocking ? "blocking" : "",
        style: { stroke, strokeWidth: isCritical ? 4 : 2 },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      };
    });

    const stuck = [...blocked]
      .map(([id, block]) => ({
        task: state.tasks[id]!,
        root: state.tasks[block.rootBlockers[0] ?? block.waitingOn[0]!]!,
        since: block.since,
      }))
      .sort((a, b) => a.since - b.since);
    return { nodes, edges, stuck, path };
  }, [state, domains, now, selected]);

  if (nodes.length === 0) return <p className="map muted">Add some tasks on the board first.</p>;
  return (
    <div className="map">
      <div
        className="map-canvas"
        onPointerMove={(e) => sendCursor(screenToFlowPosition({ x: e.clientX, y: e.clientY }))}
        onPointerLeave={() => sendCursor(null)}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ maxZoom: 1 }}
          minZoom={0.2}
          nodesDraggable={false}
          nodesConnectable={state.closedAt === null}
          deleteKeyCode={null}
          onNodeClick={(_e, node) => onSelect(node.id)}
          onPaneClick={() => onSelect(null)}
          onConnect={({ source, target }) =>
            dispatch({ type: "handoff.add", payload: { fromTaskId: source, toTaskId: target } })
          }
        >
          <Background />
          <Controls showInteractive={false} />
          {/* Cursors live in map coordinates, so they stay right at any zoom or scroll. */}
          <ViewportPortal>
            {cursors.map(([id, c]) => (
              <Cursor key={id} id={id} name={c.name} style={{ left: c.x, top: c.y }} />
            ))}
          </ViewportPortal>
        </ReactFlow>
      </div>

      <div className="map-side">
        <h3>Stuck right now</h3>
        {stuck.length === 0 && <p className="muted">Nothing is blocked.</p>}
        <ul className="plain-list">
          {stuck.slice(0, 8).map(({ task, root, since }) => (
            <li key={task.id}>
              <button className="link" onClick={() => onSelect(root.id)}>
                <strong>{domains.get(task.domainId)?.name}</strong> is blocked by{" "}
                <strong>{domains.get(root.domainId)?.name}</strong> for{" "}
                {formatDuration(now - since)}: “{task.title}” needs “{root.title}”
              </button>
            </li>
          ))}
        </ul>
        <h3>Critical path</h3>
        <p className="muted">
          {path.days > 0
            ? `At least ${path.days} day${path.days === 1 ? "" : "s"} of work left, in this order:`
            : "No work left."}
        </p>
        <ol>
          {path.taskIds.map((id) => (
            <li key={id}>{state.tasks[id]!.title}</li>
          ))}
        </ol>
        {state.closedAt === null && (
          <p className="muted">
            To add a handoff, drag from the right edge of a task to the left edge of the task that
            waits for it.
          </p>
        )}
      </div>
    </div>
  );
}

function TaskNodeView({ data, selected }: NodeProps<TaskNode>) {
  const { task, domain, color, waited, isReady, isCritical } = data;
  const classes = [
    "map-node",
    task.status,
    waited ? "blocked" : "",
    isReady ? "ready" : "",
    isCritical ? "critical" : "",
    selected ? "selected" : "",
  ];
  const label = waited
    ? `Blocked for ${waited}`
    : isReady
      ? "Ready to start"
      : { todo: "To do", in_progress: "In progress", done: "Done" }[task.status];
  return (
    <div className={classes.join(" ")} style={{ borderLeftColor: color }}>
      <Handle type="target" position={Position.Left} />
      <span className="muted">{domain}</span>
      <strong>{task.title}</strong>
      <span>{label}</span>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
