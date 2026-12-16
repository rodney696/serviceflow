CREATE TABLE IF NOT EXISTS notification_preferences (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{
    "ticket_assigned": true,
    "ticket_reassigned": true,
    "ticket_status": true,
    "ticket_comments": true,
    "ticket_reports": true,
    "object_updates": true,
    "maintenance": true,
    "procurement": true,
    "system": true
  }'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,user_id)
);

CREATE INDEX IF NOT EXISTS notification_preferences_user_idx
  ON notification_preferences(user_id);
