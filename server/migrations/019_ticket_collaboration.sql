CREATE TABLE IF NOT EXISTS ticket_transfer_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  from_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  to_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','cancelled')),
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS ticket_transfer_offers_inbox_idx
  ON ticket_transfer_offers(organization_id,to_user_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS ticket_transfer_offers_outbox_idx
  ON ticket_transfer_offers(organization_id,from_user_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ticket_transfer_one_pending_per_ticket_idx
  ON ticket_transfer_offers(ticket_id) WHERE status='pending';
