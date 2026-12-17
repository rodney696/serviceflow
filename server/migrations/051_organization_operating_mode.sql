ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS operating_mode text NOT NULL DEFAULT 'service_provider'
  CHECK (operating_mode IN ('internal','service_provider','hybrid'));

COMMENT ON COLUMN organization_settings.operating_mode IS
  'internal: requests for own staff and premises; service_provider: contract-based external customer service; hybrid: both workflows.';
