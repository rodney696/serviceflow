ALTER TABLE user_object_access_settings
  ADD COLUMN IF NOT EXISTS override_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS role_object_access_settings (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('manager','dispatcher','employee')),
  restricted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,role)
);

CREATE TABLE IF NOT EXISTS role_object_access (
  organization_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('manager','dispatcher','employee')),
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,role,object_id),
  FOREIGN KEY (organization_id,role) REFERENCES role_object_access_settings(organization_id,role) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS role_object_access_object_idx
  ON role_object_access(organization_id,object_id);

CREATE OR REPLACE FUNCTION serviceflow_can_access_object(
  p_organization_id uuid,
  p_user_id uuid,
  p_object_id uuid
) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT CASE
    WHEN m.role='admin' OR p_object_id IS NULL THEN true
    WHEN us.user_id IS NOT NULL AND us.override_enabled THEN
      (NOT us.restricted OR EXISTS (
        SELECT 1 FROM user_object_access ua
        WHERE ua.organization_id=p_organization_id
          AND ua.user_id=p_user_id AND ua.object_id=p_object_id
      ))
    WHEN rs.role IS NOT NULL THEN
      (NOT rs.restricted OR EXISTS (
        SELECT 1 FROM role_object_access ra
        WHERE ra.organization_id=p_organization_id
          AND ra.role=m.role AND ra.object_id=p_object_id
      ))
    ELSE true
  END
  FROM memberships m
  LEFT JOIN user_object_access_settings us
    ON us.organization_id=m.organization_id AND us.user_id=m.user_id
  LEFT JOIN role_object_access_settings rs
    ON rs.organization_id=m.organization_id AND rs.role=m.role
  WHERE m.organization_id=p_organization_id AND m.user_id=p_user_id
$$;
