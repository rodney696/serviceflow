CREATE TABLE IF NOT EXISTS trash_file_cleanup_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  storage_key text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS trash_file_cleanup_pending_idx
  ON trash_file_cleanup_queue(created_at) WHERE processed_at IS NULL;
