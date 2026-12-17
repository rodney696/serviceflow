ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS trash_retention_days smallint NOT NULL DEFAULT 90
    CHECK (trash_retention_days BETWEEN 1 AND 3650);
