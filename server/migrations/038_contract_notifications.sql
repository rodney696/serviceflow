CREATE TABLE IF NOT EXISTS contract_notification_log (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  days_before smallint NOT NULL CHECK (days_before IN (30,14,7,0)),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contract_id,user_id,days_before)
);
