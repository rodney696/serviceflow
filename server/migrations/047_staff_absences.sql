CREATE TABLE IF NOT EXISTS staff_absences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  absence_type text NOT NULL CHECK (absence_type IN ('vacation','sick_leave','day_off')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note text NOT NULL DEFAULT '',
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_on <= ends_on)
);

CREATE INDEX IF NOT EXISTS staff_absences_active_period_idx
  ON staff_absences(organization_id,user_id,starts_on,ends_on)
  WHERE status IN ('pending','approved');

CREATE INDEX IF NOT EXISTS staff_absences_review_queue_idx
  ON staff_absences(organization_id,status,created_at)
  WHERE status='pending';
