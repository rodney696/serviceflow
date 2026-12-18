-- Explicitly distinguish internal work from external customer service.
-- Existing hybrid-organization tickets remain NULL because their workspace
-- cannot be inferred safely from the presence of an object or customer.
ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS workspace text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tickets_workspace_check'
      AND conrelid = 'tickets'::regclass
  ) THEN
    ALTER TABLE tickets
      ADD CONSTRAINT tickets_workspace_check
      CHECK (workspace IS NULL OR workspace IN ('internal', 'external'));
  END IF;
END $$;

UPDATE tickets t
SET workspace = CASE
  WHEN settings.operating_mode = 'internal' THEN 'internal'
  WHEN settings.operating_mode = 'service_provider' THEN 'external'
  ELSE NULL
END
FROM organization_settings settings
WHERE settings.organization_id = t.organization_id
  AND t.workspace IS NULL;

CREATE INDEX IF NOT EXISTS tickets_org_workspace_created_idx
  ON tickets(organization_id, workspace, created_at DESC);

COMMENT ON COLUMN tickets.workspace IS
  'internal or external. NULL is reserved for legacy hybrid tickets awaiting explicit classification; never infer from object/customer links.';
