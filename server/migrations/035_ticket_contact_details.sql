ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS requester_name text,
  ADD COLUMN IF NOT EXISTS requester_phone text,
  ADD COLUMN IF NOT EXISTS responsible_contact_id uuid REFERENCES customer_contacts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS responsible_name text,
  ADD COLUMN IF NOT EXISTS responsible_phone text;
