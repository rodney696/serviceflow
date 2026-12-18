CREATE TABLE IF NOT EXISTS ticket_assignees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  team_id uuid REFERENCES staff_teams(id) ON DELETE SET NULL,
  team_name_snapshot text NOT NULL DEFAULT '',
  assignment_source text NOT NULL DEFAULT 'manual'
    CHECK (assignment_source IN ('manual','team')),
  assignment_status text NOT NULL DEFAULT 'pending'
    CHECK (assignment_status IN ('pending','accepted','declined','removed')),
  is_lead boolean NOT NULL DEFAULT false,
  assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  responded_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ticket_assignees_active_user_uidx
  ON ticket_assignees (organization_id, ticket_id, user_id)
  WHERE assignment_status IN ('pending','accepted');

CREATE INDEX IF NOT EXISTS ticket_assignees_user_inbox_idx
  ON ticket_assignees (organization_id, user_id, assignment_status, created_at DESC);

CREATE INDEX IF NOT EXISTS ticket_assignees_ticket_idx
  ON ticket_assignees (organization_id, ticket_id, created_at);
