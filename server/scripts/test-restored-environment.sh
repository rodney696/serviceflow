#!/usr/bin/env bash
set -Eeuo pipefail

: "${PGPASSWORD:?PGPASSWORD is required}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-serviceflow}"
PGDATABASE="${PGDATABASE:-serviceflow_ci}"
API_IMAGE="${API_IMAGE:-serviceflow-api:ci}"
TMP="$(mktemp -d)"
SUFFIX="sf-restore-ci-$$"
NETWORK="$SUFFIX"
DB="$SUFFIX-db"
API="$SUFFIX-api"
UPLOAD_VOLUME="$SUFFIX-uploads"

cleanup() {
  docker rm -f "$API" "$DB" >/dev/null 2>&1 || true
  docker volume rm "$UPLOAD_VOLUME" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

command -v docker >/dev/null 2>&1 || { echo "Docker is required." >&2; exit 1; }
docker image inspect "$API_IMAGE" >/dev/null

mkdir -p "$TMP/source-uploads"
printf 'restored ServiceFlow document fixture\n' > "$TMP/source-uploads/restore-check.txt"
tar -czf "$TMP/uploads.tar.gz" -C "$TMP/source-uploads" .

echo "Creating a real PostgreSQL custom-format backup from the migrated CI database..."
docker run --rm --network host \
  -e PGPASSWORD="$PGPASSWORD" -e PGHOST="$PGHOST" -e PGPORT="$PGPORT" \
  -e PGUSER="$PGUSER" -e PGDATABASE="$PGDATABASE" \
  -v "$TMP:/backup" postgres:16-alpine \
  sh -ec 'pg_dump --format=custom --no-owner --no-privileges --file=/backup/database.dump && pg_restore --list /backup/database.dump >/dev/null'
test -s "$TMP/database.dump"

echo "Starting a clean PostgreSQL instance and restoring the database dump..."
docker network create "$NETWORK" >/dev/null
docker volume create "$UPLOAD_VOLUME" >/dev/null
docker run -d --name "$DB" --network "$NETWORK" --network-alias db \
  -e POSTGRES_DB=serviceflow_restore -e POSTGRES_USER=serviceflow \
  -e POSTGRES_PASSWORD=serviceflow-restore-ci-password postgres:16-alpine >/dev/null

db_ready=0
for attempt in $(seq 1 40); do
  # pg_isready can report that PostgreSQL is accepting connections while
  # the image entrypoint is still creating the initial database. Require a real
  # query against the target database before attempting pg_restore.
  if docker exec "$DB" psql -U serviceflow -d serviceflow_restore -Atqc 'SELECT 1' >/dev/null 2>&1; then
    db_ready=1
    break
  fi
  sleep 1
done
if [[ "$db_ready" != "1" ]]; then docker logs "$DB"; exit 1; fi

docker exec -i "$DB" pg_restore --clean --if-exists --no-owner --no-privileges \
  -U serviceflow -d serviceflow_restore < "$TMP/database.dump"
migration_count="$(docker exec "$DB" psql -U serviceflow -d serviceflow_restore -Atc 'SELECT count(*) FROM schema_migrations')"
[[ "$migration_count" -gt 0 ]] || { echo "Restored database has no applied migration records." >&2; exit 1; }

echo "Restoring the uploaded-document archive into a fresh Docker volume..."
docker run --rm -v "$UPLOAD_VOLUME:/uploads" alpine:3.20 sh -ec 'chown 1000:1000 /uploads'
docker run --rm -v "$UPLOAD_VOLUME:/uploads" -v "$TMP:/backup:ro" alpine:3.20 \
  sh -ec 'tar -xzf /backup/uploads.tar.gz -C /uploads && test "$(cat /uploads/restore-check.txt)" = "restored ServiceFlow document fixture"'
docker run --rm -v "$UPLOAD_VOLUME:/uploads" alpine:3.20 \
  sh -ec 'chown -R 1000:1000 /uploads'

echo "Starting the API against the restored database and restored uploads volume..."
docker run -d --name "$API" --network "$NETWORK" --network-alias api \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,mode=1777 \
  -v "$UPLOAD_VOLUME:/app/uploads" \
  --security-opt no-new-privileges --cap-drop ALL \
  -e NODE_ENV=production -e PORT=3000 \
  -e DATABASE_URL=postgres://serviceflow:serviceflow-restore-ci-password@db:5432/serviceflow_restore \
  -e JWT_SECRET=serviceflow-ci-jwt-secret-at-least-32-characters \
  -e SETUP_TOKEN=serviceflow-ci-one-time-setup-token-long-enough \
  -e UPLOAD_DIR=/app/uploads "$API_IMAGE" >/dev/null

api_ready=0
for attempt in $(seq 1 40); do
  if docker run --rm --network "$NETWORK" curlimages/curl:8.12.1 \
    --silent --fail http://api:3000/readyz >/dev/null; then
    api_ready=1
    break
  fi
  if [[ "$(docker inspect -f '{{.State.Running}}' "$API")" != "true" ]]; then
    docker logs "$API"
    exit 1
  fi
  sleep 1
done
if [[ "$api_ready" != "1" ]]; then docker logs "$API"; exit 1; fi

setup_status="$(docker run --rm --network "$NETWORK" curlimages/curl:8.12.1 \
  --silent --show-error --fail http://api:3000/api/setup/status)"
echo "$setup_status" | grep -q '"initialized"' || {
  echo "Setup status endpoint did not return the expected JSON." >&2
  exit 1
}
docker run --rm -v "$UPLOAD_VOLUME:/uploads:ro" alpine:3.20 \
  sh -ec 'test "$(cat /uploads/restore-check.txt)" = "restored ServiceFlow document fixture"'

echo "Full restore integration passed: clean PostgreSQL restored, migration history intact, uploads restored, and API /readyz plus setup status responded successfully."
