ALTER TABLE memberships ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS memberships_org_active_idx ON memberships(organization_id,is_active);