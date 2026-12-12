-- How far each person has actually looked. "Catch me up" starts here.
CREATE TABLE event_cursors (
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id      uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  last_seen_seq bigint NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);

-- The unique key is also the cache key: the same person asking about the same range of changes
-- gets the stored answer instead of a second AI call.
CREATE TABLE catchups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  from_seq   bigint NOT NULL,
  to_seq     bigint NOT NULL,
  facts      jsonb NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  lines      jsonb NOT NULL,
  source     text NOT NULL DEFAULT 'template',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, event_id, from_seq, to_seq)
);

CREATE TABLE playbooks (
  event_id   uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
  club_id    uuid NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  playbook   jsonb NOT NULL,
  lessons    jsonb NOT NULL,
  source     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX playbooks_club_id_idx ON playbooks (club_id);
