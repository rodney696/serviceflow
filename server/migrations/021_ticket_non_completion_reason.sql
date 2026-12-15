ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS non_completion_reason text;
