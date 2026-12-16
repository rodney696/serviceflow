CREATE TABLE IF NOT EXISTS refresh_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  session_version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS refresh_sessions_user_active_idx
  ON refresh_sessions(user_id,organization_id,expires_at)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS refresh_sessions_family_idx
  ON refresh_sessions(family_id);
CREATE INDEX IF NOT EXISTS refresh_sessions_expiry_idx
  ON refresh_sessions(expires_at);

ALTER TABLE refresh_sessions ADD COLUMN IF NOT EXISTS rotated_at timestamptz;
