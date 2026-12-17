ALTER TABLE customer_groups
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
DROP INDEX IF EXISTS customer_groups_name_idx;
CREATE UNIQUE INDEX IF NOT EXISTS customer_groups_name_active_idx
  ON customer_groups (organization_id, lower(name))
  WHERE deleted_at IS NULL;

ALTER TABLE object_documents
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS object_documents_active_idx
  ON object_documents (organization_id,object_id,created_at DESC)
  WHERE deleted_at IS NULL;

ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS trash_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN ('customer_group','object_document','customer','object','ticket','contract')),
  entity_id uuid NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  purge_after timestamptz NOT NULL DEFAULT (now()+interval '90 days'),
  restored_at timestamptz,
  purged_at timestamptz
);
CREATE INDEX IF NOT EXISTS trash_items_active_idx
  ON trash_items (organization_id,deleted_at DESC)
  WHERE restored_at IS NULL AND purged_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS trash_items_entity_active_idx
  ON trash_items (organization_id,entity_type,entity_id)
  WHERE restored_at IS NULL AND purged_at IS NULL;

INSERT INTO role_permissions(organization_id,role,permissions)
SELECT id,'manager',
  COALESCE((SELECT permissions FROM role_permissions rp WHERE rp.organization_id=organizations.id AND rp.role='manager'),'{}'::jsonb)
  || '{"trash.view":true,"trash.restore":true}'::jsonb
FROM organizations
ON CONFLICT(organization_id,role)
DO UPDATE SET permissions=role_permissions.permissions
  || '{"trash.view":true,"trash.restore":true}'::jsonb,
  updated_at=now();

UPDATE memberships
SET permissions=permissions||'{"trash.view":true,"trash.restore":true}'::jsonb
WHERE role='manager' AND permissions_customized=false;
