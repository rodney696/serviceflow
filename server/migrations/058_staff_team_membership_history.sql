ALTER TABLE staff_team_members
  ADD COLUMN IF NOT EXISTS removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS staff_team_members_active_idx
  ON staff_team_members (organization_id, team_id, user_id)
  WHERE removed_at IS NULL;
