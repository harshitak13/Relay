CREATE TABLE clubs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  -- Whoever has this secret can join. Admins can rotate it, which kills old links.
  invite_token text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Many-to-many: a person can be in several clubs, a club has many people.
CREATE TABLE club_members (
  club_id   uuid NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  is_admin  boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);
CREATE INDEX club_members_user_id_idx ON club_members (user_id);

CREATE TABLE domains (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  name    text NOT NULL,
  color   text NOT NULL,
  UNIQUE (club_id, name),
  UNIQUE (id, club_id) -- lets domain_members reference both columns below
);

-- The two composite foreign keys make it impossible to be in a domain of a club you are not a
-- member of, and leaving a club removes you from its domains automatically.
CREATE TABLE domain_members (
  domain_id uuid NOT NULL,
  club_id   uuid NOT NULL,
  user_id   uuid NOT NULL,
  is_lead   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (domain_id, user_id),
  FOREIGN KEY (domain_id, club_id) REFERENCES domains (id, club_id) ON DELETE CASCADE,
  FOREIGN KEY (club_id, user_id) REFERENCES club_members (club_id, user_id) ON DELETE CASCADE
);

CREATE TABLE events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id    uuid NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  name       text NOT NULL,
  event_date date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_club_id_idx ON events (club_id);
