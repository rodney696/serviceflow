CREATE TABLE IF NOT EXISTS user_object_access_settings (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restricted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,user_id),
  FOREIGN KEY (organization_id,user_id) REFERENCES memberships(organization_id,user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_object_access (
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,user_id,object_id),
  FOREIGN KEY (organization_id,user_id) REFERENCES memberships(organization_id,user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS user_object_access_object_idx ON user_object_access(organization_id,object_id);
