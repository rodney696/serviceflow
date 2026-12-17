CREATE TABLE IF NOT EXISTS staff_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS staff_teams_organization_name_uidx
  ON staff_teams (organization_id, lower(name));

CREATE INDEX IF NOT EXISTS staff_teams_active_idx
  ON staff_teams (organization_id, is_active, lower(name));

CREATE TABLE IF NOT EXISTS staff_team_members (
  team_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (team_id, organization_id)
    REFERENCES staff_teams(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS staff_team_members_user_idx
  ON staff_team_members (organization_id, user_id);
