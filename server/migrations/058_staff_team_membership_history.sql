ALTER TABLE staff_team_members
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by uuid REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE staff_team_members
  ALTER COLUMN id SET NOT NULL;

ALTER TABLE staff_team_members
  DROP CONSTRAINT IF EXISTS staff_team_members_pkey;

ALTER TABLE staff_team_members
  ADD CONSTRAINT staff_team_members_pkey PRIMARY KEY (id);

DROP INDEX IF EXISTS staff_team_members_active_idx;
CREATE UNIQUE INDEX staff_team_members_active_idx
  ON staff_team_members (organization_id, team_id, user_id)
  WHERE removed_at IS NULL;
