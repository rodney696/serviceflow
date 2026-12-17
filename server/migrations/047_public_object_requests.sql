ALTER TABLE organization_settings
  ADD COLUMN IF NOT EXISTS qr_beta_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE objects
  ADD COLUMN IF NOT EXISTS public_description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS public_request_token text;

CREATE UNIQUE INDEX IF NOT EXISTS objects_public_request_token_uidx
  ON objects(public_request_token)
  WHERE public_request_token IS NOT NULL;

ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'internal'
    CHECK (source IN ('internal','public')),
  ADD COLUMN IF NOT EXISTS occurred_on date,
  ADD COLUMN IF NOT EXISTS reported_priority text
    CHECK (reported_priority IS NULL OR reported_priority IN ('low','normal','high')),
  ADD COLUMN IF NOT EXISTS priority_review_status text NOT NULL DEFAULT 'not_required'
    CHECK (priority_review_status IN ('not_required','pending','confirmed','changed'));
