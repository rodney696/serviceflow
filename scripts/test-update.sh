#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"

cat > "$TMP/bin/git" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
echo "$*" >> "$MOCK_GIT_LOG"
case "$1" in
  status)
    if [[ "${MOCK_DIRTY:-0}" == "1" ]]; then echo " M local-change.txt"; fi
    ;;
  remote)
    [[ "$2" == "get-url" ]] || exit 2
    echo "https://github.com/rodney696/serviceflow.git"
    ;;
  rev-parse)
    if [[ "$2" == "HEAD" ]]; then
      echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    elif [[ "$2" == "v1.0.1^{commit}" ]]; then
      echo "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    else
      exit 2
    fi
    ;;
  fetch) exit 0 ;;
  checkout)
    [[ "$2" == "--detach" ]] || exit 2
    printf '%s\n' "$3" > "$MOCK_ROOT/current_ref"
    ;;
  *) exit 3 ;;
esac
MOCK
chmod +x "$TMP/bin/git"

cat > "$TMP/bin/curl" <<'MOCK'
#!/usr/bin/env bash
echo '{"tag_name":"v1.0.1"}'
MOCK
chmod +x "$TMP/bin/curl"

cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
echo "$*" >> "$MOCK_DOCKER_LOG"
[[ "$1" == "compose" ]] || exit 2
shift
while [[ "${1:-}" == "-f" ]]; do shift 2; done
case "$1" in
  version) exit 0 ;;
  stop) echo stop >> "$MOCK_ROOT/service-events" ;;
  start) echo start >> "$MOCK_ROOT/service-events" ;;
  config) exit 0 ;;
  up) echo up >> "$MOCK_ROOT/service-events" ;;
  exec)
    if [[ "$*" == *pg_dump* ]]; then
      printf 'mock-postgresql-custom-dump\n'
    elif [[ "$*" == *pg_restore* ]]; then
      cat >/dev/null
    elif [[ "$*" == *"node -e"* ]]; then
      current_ref="$(cat "$MOCK_ROOT/current_ref")"
      if [[ "$current_ref" == "v1.0.1" && "${MOCK_FAIL_NEW_READY:-0}" == "1" ]]; then exit 1; fi
    else
      exit 3
    fi
    ;;
  run)
    if [[ "$*" == *"tar -czf"* ]]; then
      tar -czf "$BACKUP_DIR/uploads.tar.gz" -C "$MOCK_ROOT/uploads" .
    elif [[ "$*" == *"tar -tzf"* ]]; then
      tar -tzf "$BACKUP_DIR/uploads.tar.gz" >/dev/null
    else
      exit 4
    fi
    ;;
  *) exit 5 ;;
esac
MOCK
chmod +x "$TMP/bin/docker"

create_fixture() {
  local target="$1"
  mkdir -p "$target/.git" "$target/scripts" "$target/uploads"
  cp "$ROOT/update.sh" "$target/update.sh"
  cp "$ROOT/scripts/backup.sh" "$target/scripts/backup.sh"
  cp "$ROOT/docker-compose.yml" "$target/docker-compose.yml"
  printf 'POSTGRES_PASSWORD=test-password\nJWT_SECRET=test-secret\nSETUP_TOKEN=test-token\nSERVICEFLOW_DEMO=0\n' > "$target/.env"
  printf 'test upload\n' > "$target/uploads/document.txt"
  printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' > "$target/current_ref"
}

run_update() {
  local target="$1"
  shift
  (cd "$target" && env MOCK_ROOT="$target" MOCK_GIT_LOG="$target/git.log" MOCK_DOCKER_LOG="$target/docker.log" PATH="$TMP/bin:$PATH" SERVICEFLOW_READY_ATTEMPTS=1 SERVICEFLOW_READY_DELAY=0 "$@" bash ./update.sh)
}

# Successful update resolves the latest release, backs up data, switches tag and checks readiness.
create_fixture "$TMP/success"
run_update "$TMP/success" >"$TMP/success.log"
[[ "$(cat "$TMP/success/current_ref")" == "v1.0.1" ]]
BACKUP_PATH="$(find "$TMP/success/backups" -maxdepth 1 -type d -name 'serviceflow-*' -print -quit)"
[[ -n "$BACKUP_PATH" && -s "$BACKUP_PATH/database.dump" && -s "$BACKUP_PATH/uploads.tar.gz" ]]
grep -Fq "fetch --depth 1 origin refs/tags/v1.0.1:refs/tags/v1.0.1" "$TMP/success/git.log"

# Failed readiness rolls back application code and leaves the verified backup available.
create_fixture "$TMP/rollback"
if run_update "$TMP/rollback" MOCK_FAIL_NEW_READY=1 SERVICEFLOW_VERSION=v1.0.1 >"$TMP/rollback.log" 2>&1; then
  echo "Updater did not fail when the new release failed readiness." >&2
  exit 1
fi
[[ "$(cat "$TMP/rollback/current_ref")" == "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ]]
[[ -n "$(find "$TMP/rollback/backups" -maxdepth 1 -type d -name 'serviceflow-*' -print -quit)" ]]
grep -Fq "База данных не откатывалась" "$TMP/rollback.log"

# Local changes must stop the update before fetching a release or creating a backup.
create_fixture "$TMP/dirty"
if run_update "$TMP/dirty" MOCK_DIRTY=1 >"$TMP/dirty.log" 2>&1; then
  echo "Updater ignored a dirty working tree." >&2
  exit 1
fi
! grep -Fq "fetch " "$TMP/dirty/git.log"
[[ ! -d "$TMP/dirty/backups" ]]

bash -n "$ROOT/update.sh"
echo "Updater tests passed: release selection, verified backup, readiness check, rollback and dirty-tree safety."
