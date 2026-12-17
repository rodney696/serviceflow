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

-- Add the new permission only to the untouched default manager template.
-- Customized role templates must retain the administrator's explicit choices.
UPDATE role_permissions
SET permissions = permissions || '{"team.availability.manage":true}'::jsonb,
    updated_at = now()
WHERE role = 'manager' AND permissions = '{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"objects.create":true,"users.view":true,"users.invite":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true,"tickets.transfer":true}'::jsonb;

-- Existing members inherit the new permission only when their role template does.
UPDATE memberships m
SET permissions = m.permissions || '{"team.availability.manage":true}'::jsonb
WHERE m.role = 'manager' AND m.permissions_customized = false
  AND EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.organization_id = m.organization_id
      AND rp.role = 'manager'
      AND rp.permissions->>'team.availability.manage' = 'true'
  );
