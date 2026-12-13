CREATE TABLE IF NOT EXISTS procurement_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  object_id uuid REFERENCES objects(id) ON DELETE SET NULL,
  ticket_id uuid REFERENCES tickets(id) ON DELETE SET NULL,
  item_name text NOT NULL,
  quantity numeric(12,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'шт.' CHECK (char_length(unit) <= 24),
  reason text NOT NULL,
  comment text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','under_review','needs_clarification','approved','rejected','ordered','ready_for_pickup','received')),
  pickup_location text,
  responsible_name text,
  decision_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS procurement_org_status_idx ON procurement_requests(organization_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS procurement_requester_idx ON procurement_requests(organization_id,requested_by,created_at DESC);