CREATE TABLE IF NOT EXISTS customer_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_groups_name_idx ON customer_groups (organization_id, lower(name));
ALTER TABLE customers ADD COLUMN IF NOT EXISTS group_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='customers_group_org_fk') THEN
    ALTER TABLE customers ADD CONSTRAINT customers_group_org_fk
      FOREIGN KEY (organization_id, group_id) REFERENCES customer_groups (organization_id, id)
      ON DELETE SET NULL (group_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS customers_group_idx ON customers (organization_id, group_id) WHERE group_id IS NOT NULL;
