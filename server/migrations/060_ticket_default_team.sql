ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS default_team_id uuid REFERENCES staff_teams(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS tickets_default_team_idx
  ON tickets (organization_id, default_team_id)
  WHERE default_team_id IS NOT NULL;
