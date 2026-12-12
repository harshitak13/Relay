-- The append-only log: THE source of truth for tasks and handoffs. Rows are only ever
-- inserted. There is deliberately no "tasks" table: tasks are what you get by replaying this.
CREATE TABLE operations (
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  seq        bigint NOT NULL,
  op_id      uuid NOT NULL,
  actor_id   uuid NOT NULL,
  type       text NOT NULL,
  payload    jsonb NOT NULL,
  hlc        text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- FENCING. If two servers ever both believe they own an event, both will try to write the
  -- same next seq, and the database lets exactly one of them succeed.
  PRIMARY KEY (event_id, seq),
  -- IDEMPOTENCY. The same op sent twice can't be stored twice.
  UNIQUE (event_id, op_id)
);

-- Cached projections, so loading an event is "latest snapshot + the few ops after it".
-- Safe to delete at any time: they can always be rebuilt from operations.
CREATE TABLE snapshots (
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  seq        bigint NOT NULL,
  state      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, seq)
);
