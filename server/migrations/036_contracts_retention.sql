INSERT INTO organization_settings(organization_id)
SELECT id FROM organizations ON CONFLICT(organization_id) DO NOTHING;

ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS contract_retention_years smallint NOT NULL DEFAULT 1
    CHECK (contract_retention_years BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS contract_auto_purge_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS backup_retention_count smallint NOT NULL DEFAULT 3
    CHECK (backup_retention_count BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS backup_retention_days smallint NOT NULL DEFAULT 30
    CHECK (backup_retention_days BETWEEN 1 AND 365);

CREATE TABLE IF NOT EXISTS contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  contract_number text NOT NULL CHECK (char_length(btrim(contract_number)) BETWEEN 1 AND 120),
  start_date date NOT NULL,
  end_date date NOT NULL,
  terminated_at date,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft','active','terminated','renewed')),
  notes text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  UNIQUE (organization_id, customer_id, contract_number),
  UNIQUE (organization_id, id)
);
CREATE INDEX IF NOT EXISTS contracts_customer_dates_idx
  ON contracts (organization_id, customer_id, end_date DESC);

CREATE TABLE IF NOT EXISTS contract_objects (
  organization_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contract_id, object_id),
  FOREIGN KEY (organization_id, contract_id)
    REFERENCES contracts(organization_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS contract_objects_object_idx
  ON contract_objects (organization_id, object_id);

CREATE TABLE IF NOT EXISTS customer_retention (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived','retention','purge_due','purged')),
  retention_started_at date,
  retention_until date,
  hold boolean NOT NULL DEFAULT false,
  hold_reason text,
  archived_at timestamptz,
  purge_due_at timestamptz,
  purged_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, customer_id),
  CHECK (NOT hold OR hold_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS customer_retention_due_idx
  ON customer_retention (organization_id, retention_until)
  WHERE status IN ('retention','purge_due') AND hold=false;

CREATE TABLE IF NOT EXISTS data_purge_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  customer_id uuid,
  customer_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('retention_started','hold_set','hold_released','purge_previewed','purged','exported')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS data_purge_audit_org_created_idx
  ON data_purge_audit (organization_id, created_at DESC);

INSERT INTO role_permissions(organization_id, role, permissions)
SELECT id, 'manager',
  COALESCE((SELECT permissions FROM role_permissions rp WHERE rp.organization_id=organizations.id AND rp.role='manager'),'{}'::jsonb)
  || '{"contracts.view":true,"contracts.manage":true,"retention.view":true,"retention.manage":true}'::jsonb
FROM organizations
ON CONFLICT (organization_id, role)
DO UPDATE SET permissions=role_permissions.permissions
  || '{"contracts.view":true,"contracts.manage":true,"retention.view":true,"retention.manage":true}'::jsonb,
  updated_at=now();

UPDATE memberships
SET permissions=permissions
  || '{"contracts.view":true,"contracts.manage":true,"retention.view":true,"retention.manage":true}'::jsonb
WHERE role='manager' AND permissions_customized=false;
