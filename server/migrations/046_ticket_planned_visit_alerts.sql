CREATE TABLE IF NOT EXISTS ticket_planned_visit_alerts (
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  planned_at timestamptz NOT NULL,
  alerted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(ticket_id,planned_at)
);

CREATE INDEX IF NOT EXISTS tickets_planned_visit_due_idx
  ON tickets(planned_at,id)
  WHERE planned_at IS NOT NULL AND status NOT IN ('completed','cancelled');
