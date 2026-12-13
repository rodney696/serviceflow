#!/usr/bin/env bash
set -Eeuo pipefail

: "${PGPASSWORD:?PGPASSWORD is required}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-serviceflow}"
PGDATABASE="${PGDATABASE:-serviceflow_ci}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/uploads" "$TMP/restored-uploads"
printf 'ServiceFlow PostgreSQL and uploads round-trip fixture\n' > "$TMP/uploads/roundtrip.txt"
tar -czf "$TMP/uploads.tar.gz" -C "$TMP/uploads" .
(
  cd "$TMP"
  sha256sum uploads.tar.gz > SHA256SUMS
)

# Use the same PostgreSQL major version as CI and exercise a real custom-format
# dump, restore into a separate database, and verify the restored row.
docker run --rm --network host \
  -e PGPASSWORD="$PGPASSWORD" \
  -e PGHOST="$PGHOST" \
  -e PGPORT="$PGPORT" \
  -e PGUSER="$PGUSER" \
  -e PGDATABASE="$PGDATABASE" \
  -v "$TMP:/roundtrip" \
  postgres:16-alpine sh -ec '
    psql -v ON_ERROR_STOP=1 <<SQL
DROP SCHEMA IF EXISTS serviceflow_backup_roundtrip CASCADE;
CREATE SCHEMA serviceflow_backup_roundtrip;
CREATE TABLE serviceflow_backup_roundtrip.marker(id integer PRIMARY KEY, payload text NOT NULL);
INSERT INTO serviceflow_backup_roundtrip.marker(id,payload) VALUES(1,\$\$restored-from-custom-dump\$\$);
SQL
    pg_dump --format=custom --no-owner --no-privileges \
      --schema=serviceflow_backup_roundtrip \
      --file=/roundtrip/database.dump
    test -s /roundtrip/database.dump
    pg_restore --list /roundtrip/database.dump >/dev/null
    dropdb --if-exists --maintenance-db=postgres serviceflow_restore_ci
    createdb --maintenance-db=postgres serviceflow_restore_ci
    pg_restore --no-owner --no-privileges \
      --dbname=serviceflow_restore_ci /roundtrip/database.dump
    restored="$(psql --dbname=serviceflow_restore_ci --tuples-only --no-align \
      --command="SELECT payload FROM serviceflow_backup_roundtrip.marker WHERE id=1")"
    test "$restored" = "restored-from-custom-dump"
  '

tar -xzf "$TMP/uploads.tar.gz" -C "$TMP/restored-uploads"
cmp "$TMP/uploads/roundtrip.txt" "$TMP/restored-uploads/roundtrip.txt"
(
  cd "$TMP"
  sha256sum -c SHA256SUMS
)
echo "PostgreSQL and uploads round-trip passed: custom dump restored into a separate database; uploaded file restored and checksum verified."
