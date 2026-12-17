ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

-- Existing completed tickets predate this field. updated_at is the best
-- available approximation for their historical completion date.
UPDATE tickets
SET completed_at = updated_at
WHERE status = 'completed' AND completed_at IS NULL;

CREATE INDEX IF NOT EXISTS tickets_org_completed_at_idx
  ON tickets(organization_id, completed_at)
  WHERE completed_at IS NOT NULL;
