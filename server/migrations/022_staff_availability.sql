CREATE TABLE IF NOT EXISTS staff_availability (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','busy','unavailable')),
  reason text NOT NULL DEFAULT '',
  object_id uuid REFERENCES objects(id) ON DELETE SET NULL,
  available_until timestamptz,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,user_id)
);

CREATE INDEX IF NOT EXISTS staff_availability_status_idx
  ON staff_availability(organization_id,status,available_until);

UPDATE role_permissions
SET permissions = permissions || '{"team.availability.manage":true}'::jsonb,
    updated_at = now()
WHERE role = 'manager';

UPDATE memberships
SET permissions = permissions || '{"team.availability.manage":true}'::jsonb
WHERE role = 'manager' AND permissions_customized = false;
