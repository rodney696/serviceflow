CREATE TABLE IF NOT EXISTS object_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  object_id uuid NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS object_comments_org_object_idx
  ON object_comments(organization_id,object_id,created_at DESC);
CREATE INDEX IF NOT EXISTS activity_object_timeline_idx
  ON activity_log(organization_id,entity_type,entity_id,created_at DESC);
