ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS priority_reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS priority_review_reason text;
