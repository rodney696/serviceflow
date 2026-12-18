ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS profession text;

ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS profession text;

COMMENT ON COLUMN memberships.profession IS
  'Employee profession within this organization. Informational only; it does not restrict assignment or routing.';
