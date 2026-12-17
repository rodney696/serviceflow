CREATE TABLE IF NOT EXISTS customer_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, customer_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS customer_departments_name_idx
  ON customer_departments (organization_id, customer_id, lower(name));

ALTER TABLE objects
  ADD COLUMN IF NOT EXISTS department_id uuid
  REFERENCES customer_departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS objects_department_idx
  ON objects (organization_id, department_id)
  WHERE department_id IS NOT NULL;
