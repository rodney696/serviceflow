ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS operating_mode text NOT NULL DEFAULT 'service_provider'
  CHECK (operating_mode IN ('internal','service_provider','hybrid'));

COMMENT ON COLUMN organization_settings.operating_mode IS
  'internal: requests and workflows within the organization; service_provider: services and requests for external clients across any industry; hybrid: both workflows.';
