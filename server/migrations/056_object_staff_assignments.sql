CREATE TABLE IF NOT EXISTS object_staff_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  started_on date NOT NULL DEFAULT CURRENT_DATE,
  ended_on date,
  assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ended_by uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK (ended_on IS NULL OR ended_on >= started_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS object_staff_assignments_active_unique
  ON object_staff_assignments(organization_id,object_id,user_id) WHERE ended_on IS NULL;
CREATE INDEX IF NOT EXISTS object_staff_assignments_history_idx
  ON object_staff_assignments(organization_id,object_id,started_on DESC,assigned_at DESC);
CREATE INDEX IF NOT EXISTS object_staff_assignments_user_active_idx
  ON object_staff_assignments(organization_id,user_id,object_id) WHERE ended_on IS NULL;
