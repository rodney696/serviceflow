CREATE TABLE IF NOT EXISTS storage_alert_state (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  threshold_percent smallint NOT NULL CHECK (threshold_percent IN (70,85,95)),
  active boolean NOT NULL DEFAULT false,
  last_triggered_at timestamptz,
  last_percent smallint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,threshold_percent)
);
