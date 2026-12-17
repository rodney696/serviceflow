ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS company_mobile_phone varchar(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS company_landline_phone varchar(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS company_email varchar(254) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dispatcher_mobile_phone varchar(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dispatcher_landline_phone varchar(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dispatcher_email varchar(254) NOT NULL DEFAULT '';
