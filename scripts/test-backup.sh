#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/backup" "$TMP/uploads"
: > "$TMP/backup/database.dump"
: > "$TMP/backup/uploads.tar.gz"
(
  cd "$TMP/backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)

# Restore must verify checksums before invoking Docker.
cat > "$TMP/bin/docker-preflight" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" && "$2" == "version" ]]; then exit 0; fi
echo "Docker must not be invoked by the safety preflight test: $*" >&2
exit 90
MOCK
chmod +x "$TMP/bin/docker-preflight"
mkdir "$TMP/preflight-bin"
cp "$TMP/bin/docker-preflight" "$TMP/preflight-bin/docker"
if PATH="$TMP/preflight-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/backup" --yes >/dev/null 2>&1; then
  echo "Restore safety preflight unexpectedly proceeded without Docker." >&2
  exit 1
else
  status=$?
  [[ "$status" -eq 90 ]] || { echo "Unexpected restore preflight exit: $status" >&2; exit 1; }
fi

printf 'corrupt' >> "$TMP/backup/database.dump"
if (cd "$TMP/backup" && sha256sum -c SHA256SUMS >/dev/null 2>&1); then
  echo "Checksum validation did not detect a corrupted backup." >&2
  exit 1
fi

# Exercise backup orchestration with a deterministic Docker/Compose mock.
cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$1" == "compose" ]] || exit 2
shift
case "$1" in
  version) exit 0 ;;
  stop) echo stop >> "$MOCK_ROOT/service-events"; exit 0 ;;
  start) echo start >> "$MOCK_ROOT/service-events"; exit 0 ;;
  exec)
    if [[ "$*" == *pg_dump* ]]; then
      printf 'mock-postgresql-custom-dump\n'
    elif [[ "$*" == *pg_restore* ]]; then
      dump="$(cat)"
      [[ -n "$dump" ]]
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
printf 'sample document\n' > "$TMP/uploads/document.txt"
MOCK_ROOT="$TMP" BACKUP_ROOT="$TMP/output" PATH="$TMP/bin:$PATH" bash "$ROOT/scripts/backup.sh" >/dev/null
BACKUP_PATH="$(find "$TMP/output" -maxdepth 1 -type d -name 'serviceflow-*' -print -quit)"
[[ -n "$BACKUP_PATH" && -s "$BACKUP_PATH/database.dump" && -s "$BACKUP_PATH/uploads.tar.gz" ]]
(cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null)
[[ "$(cat "$TMP/service-events")" == $'stop\nstart' ]] || {
  echo "Backup did not stop and restart application services in order." >&2
  exit 1
}

bash -n "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh"
echo "Backup tests passed: checksum guard, backup validation, and service restart orchestration."
