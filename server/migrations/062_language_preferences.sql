-- Language preferences are account-level, while the organization provides a fallback.
-- NULL means "inherit the current organization's default language".
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS preferred_language text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_preferred_language_check'
      AND conrelid = 'users'::regclass
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_preferred_language_check
      CHECK (preferred_language IS NULL OR preferred_language IN ('ru', 'en'));
  END IF;
END
$$;

ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS default_language text NOT NULL DEFAULT 'ru';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organization_settings_default_language_check'
      AND conrelid = 'organization_settings'::regclass
  ) THEN
    ALTER TABLE organization_settings
      ADD CONSTRAINT organization_settings_default_language_check
      CHECK (default_language IN ('ru', 'en'));
  END IF;
END
$$;

COMMENT ON COLUMN users.preferred_language IS
  'Account-level interface language override; NULL inherits the active organization default.';
COMMENT ON COLUMN organization_settings.default_language IS
  'Default interface language for organization members who have not selected an override.';
