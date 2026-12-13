CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  legal_name text,
  inn text,
  phone text,
  email text,
  address text,
  notes text,
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, inn)
);
CREATE INDEX IF NOT EXISTS customers_org_name_idx ON customers(organization_id, name);

ALTER TABLE objects ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES customers(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS objects_customer_idx ON objects(organization_id, customer_id);

CREATE TABLE IF NOT EXISTS customer_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  position text,
  phone text,
  email text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_contacts_customer_idx ON customer_contacts(organization_id, customer_id, full_name);

CREATE TABLE IF NOT EXISTS object_responsibles (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES customer_contacts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (object_id, contact_id)
);
CREATE INDEX IF NOT EXISTS object_responsibles_contact_idx ON object_responsibles(organization_id, contact_id);
