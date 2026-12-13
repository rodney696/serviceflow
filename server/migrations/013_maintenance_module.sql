CREATE UNIQUE INDEX IF NOT EXISTS objects_org_id_unique ON objects(organization_id,id);

CREATE TABLE IF NOT EXISTS maintenance_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 180),
  description text NOT NULL DEFAULT '',
  interval_days integer NOT NULL CHECK (interval_days BETWEEN 1 AND 3650),
  next_due_at date NOT NULL,
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id,object_id) REFERENCES objects(organization_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS maintenance_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES maintenance_plans(id) ON DELETE CASCADE,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  performed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  performed_at timestamptz NOT NULL DEFAULT now(),
  findings text NOT NULL DEFAULT '',
  work_done text NOT NULL CHECK (char_length(work_done) BETWEEN 1 AND 10000),
  next_due_at date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id,object_id) REFERENCES objects(organization_id,id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS maintenance_plans_due_idx ON maintenance_plans(organization_id,next_due_at) WHERE is_active=true;
CREATE INDEX IF NOT EXISTS maintenance_plans_object_idx ON maintenance_plans(organization_id,object_id);
CREATE INDEX IF NOT EXISTS maintenance_visits_plan_idx ON maintenance_visits(organization_id,plan_id,performed_at DESC);
