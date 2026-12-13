CREATE TABLE IF NOT EXISTS ticket_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  findings text NOT NULL DEFAULT '',
  work_done text NOT NULL,
  remaining_work text NOT NULL DEFAULT '',
  next_steps text NOT NULL DEFAULT '',
  resolution_type text NOT NULL CHECK (resolution_type IN ('fixed_onsite','resolved_remotely','self_resolved','cancelled','not_resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ticket_reports_org_ticket_idx
  ON ticket_reports(organization_id,ticket_id,created_at DESC);
