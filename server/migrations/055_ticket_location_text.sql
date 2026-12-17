ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS location_text text NOT NULL DEFAULT ''
  CHECK (char_length(location_text) <= 250);

COMMENT ON COLUMN tickets.location_text IS
  'Specific room, floor, entrance, or work location within the selected object.';
