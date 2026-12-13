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
      if [[ "${MOCK_FAIL_BACKUP_DUMP:-0}" == "1" ]]; then exit 43; fi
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

# A failed database dump must still restart API/web and propagate the failure.
rm -f "$TMP/service-events"
if MOCK_ROOT="$TMP" MOCK_FAIL_BACKUP_DUMP=1 BACKUP_ROOT="$TMP/failed-output" PATH="$TMP/bin:$PATH" bash "$ROOT/scripts/backup.sh" >/dev/null 2>&1; then
  echo "Backup failure was not propagated." >&2
  exit 1
else
  status=$?
  [[ "$status" -eq 43 ]] || { echo "Unexpected backup failure exit: $status" >&2; exit 1; }
fi
printf "%s\n" stop start > "$TMP/expected-backup-events"
cmp -s "$TMP/service-events" "$TMP/expected-backup-events" || { echo "Backup failure left API/web stopped." >&2; exit 1; }

mkdir -p "$TMP/restore-backup" "$TMP/restore-bin" "$TMP/restore-uploads"
printf 'valid database dump\n' > "$TMP/restore-backup/database.dump"
printf 'restored document\n' > "$TMP/restore-source.txt"
tar -czf "$TMP/restore-backup/uploads.tar.gz" -C "$TMP" restore-source.txt
(
  cd "$TMP/restore-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
cat > "$TMP/restore-bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$1" == "compose" ]] || exit 2
shift
case "$1" in
  version) exit 0 ;;
  exec)
    if [[ "$*" == *"pg_restore --list"* ]]; then
      dump="$(cat)"
      [[ -n "$dump" ]]
    elif [[ "$*" == *"pg_restore --clean"* ]]; then
      dump="$(cat)"
      [[ -n "$dump" ]]
      echo database-restored >> "$MOCK_ROOT/restore-events"
    else
      exit 3
    fi
    ;;
  stop) echo stop >> "$MOCK_ROOT/restore-events" ;;
  start) echo start >> "$MOCK_ROOT/restore-events" ;;
  run)
    if [[ "$*" == *"tar -tzf"* ]]; then
      tar -tzf "$BACKUP_DIR/uploads.tar.gz" > "$MOCK_ROOT/archive-list"
      awk 'BEGIN { bad=0 } /^\// { bad=1 } /(^|\/)\.\.(\/|$)/ { bad=1 } END { exit bad }' "$MOCK_ROOT/archive-list"
      tar -tvzf "$BACKUP_DIR/uploads.tar.gz" > "$MOCK_ROOT/archive-details"
      awk 'substr($0,1,1)=="l" || substr($0,1,1)=="h" { bad=1 } END { exit bad }' "$MOCK_ROOT/archive-details"
    elif [[ "$*" == *"find /uploads"* ]]; then
      echo uploads-restored >> "$MOCK_ROOT/restore-events"
      find "$MOCK_ROOT/restore-uploads" -mindepth 1 -delete
      tar -xzf "$BACKUP_DIR/uploads.tar.gz" -C "$MOCK_ROOT/restore-uploads"
    else
      exit 4
    fi
    ;;
  *) exit 5 ;;
esac
MOCK
chmod +x "$TMP/restore-bin/docker"
printf 'old document\n' > "$TMP/restore-uploads/old.txt"
MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/restore-backup" --yes >/dev/null
[[ -f "$TMP/restore-uploads/restore-source.txt" && ! -e "$TMP/restore-uploads/old.txt" ]]
printf 'stop\ndatabase-restored\nuploads-restored\nstart\n' > "$TMP/expected-events"
cmp -s "$TMP/restore-events" "$TMP/expected-events" || {
  echo "Successful restore did not restore data and restart services in the expected order." >&2
  exit 1
}

# Reject symlinks before stopping the application, even when the archive checksum is valid.
mkdir -p "$TMP/malicious-backup"
cp "$TMP/restore-backup/database.dump" "$TMP/malicious-backup/database.dump"
ln -s /etc/passwd "$TMP/malicious-link"
tar -czf "$TMP/malicious-backup/uploads.tar.gz" -C "$TMP" malicious-link
(
  cd "$TMP/malicious-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/malicious-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/malicious-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted an archive containing a symbolic link." >&2
  exit 1
fi
[[ ! -e "$TMP/restore-events" ]] || {
  echo "Application was stopped before unsafe archive contents were rejected." >&2
  exit 1
}

# A failed database restore must not restart the application over partial data.
mkdir -p "$TMP/failing-bin"
sed 's/echo database-restored >>/echo database-restore-failed >>/; /echo database-restore-failed >>/a\      exit 42' "$TMP/restore-bin/docker" > "$TMP/failing-bin/docker"
chmod +x "$TMP/failing-bin/docker"
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" PATH="$TMP/failing-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/restore-backup" --yes >/dev/null 2>&1; then
  echo "Restore failure was not propagated." >&2
  exit 1
else
  status=$?
  [[ "$status" -eq 42 ]] || { echo "Unexpected restore failure exit: $status" >&2; exit 1; }
fi
printf 'stop\ndatabase-restore-failed\n' > "$TMP/expected-events"
cmp -s "$TMP/restore-events" "$TMP/expected-events" || {
  echo "Failed restore restarted API/web despite a partial restore." >&2
  exit 1
}

bash -n "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh"
echo "Backup tests passed: checksum guard, backup validation, and service restart orchestration."
stop\nstart' ]] || {
  echo "Backup failure left API/web stopped instead of restarting them." >&2
  exit 1
}

# Exercise a complete restore with mocked Docker/Compose and a real tar archive.
mkdir -p "$TMP/restore-backup" "$TMP/restore-bin" "$TMP/restore-uploads"
printf 'valid database dump\n' > "$TMP/restore-backup/database.dump"
printf 'restored document\n' > "$TMP/restore-source.txt"
tar -czf "$TMP/restore-backup/uploads.tar.gz" -C "$TMP" restore-source.txt
(
  cd "$TMP/restore-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
cat > "$TMP/restore-bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$1" == "compose" ]] || exit 2
shift
case "$1" in
  version) exit 0 ;;
  exec)
    if [[ "$*" == *"pg_restore --list"* ]]; then
      dump="$(cat)"
      [[ -n "$dump" ]]
    elif [[ "$*" == *"pg_restore --clean"* ]]; then
      dump="$(cat)"
      [[ -n "$dump" ]]
      echo database-restored >> "$MOCK_ROOT/restore-events"
    else
      exit 3
    fi
    ;;
  stop) echo stop >> "$MOCK_ROOT/restore-events" ;;
  start) echo start >> "$MOCK_ROOT/restore-events" ;;
  run)
    if [[ "$*" == *"tar -tzf"* ]]; then
      tar -tzf "$BACKUP_DIR/uploads.tar.gz" > "$MOCK_ROOT/archive-list"
      awk 'BEGIN { bad=0 } /^\// { bad=1 } /(^|\/)\.\.(\/|$)/ { bad=1 } END { exit bad }' "$MOCK_ROOT/archive-list"
      tar -tvzf "$BACKUP_DIR/uploads.tar.gz" > "$MOCK_ROOT/archive-details"
      awk 'substr($0,1,1)=="l" || substr($0,1,1)=="h" { bad=1 } END { exit bad }' "$MOCK_ROOT/archive-details"
    elif [[ "$*" == *"find /uploads"* ]]; then
      echo uploads-restored >> "$MOCK_ROOT/restore-events"
      find "$MOCK_ROOT/restore-uploads" -mindepth 1 -delete
      tar -xzf "$BACKUP_DIR/uploads.tar.gz" -C "$MOCK_ROOT/restore-uploads"
    else
      exit 4
    fi
    ;;
  *) exit 5 ;;
esac
MOCK
chmod +x "$TMP/restore-bin/docker"
printf 'old document\n' > "$TMP/restore-uploads/old.txt"
MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/restore-backup" --yes >/dev/null
[[ -f "$TMP/restore-uploads/restore-source.txt" && ! -e "$TMP/restore-uploads/old.txt" ]]
printf 'stop\ndatabase-restored\nuploads-restored\nstart\n' > "$TMP/expected-events"
cmp -s "$TMP/restore-events" "$TMP/expected-events" || {
  echo "Successful restore did not restore data and restart services in the expected order." >&2
  exit 1
}

# Reject symlinks before stopping the application, even when the archive checksum is valid.
mkdir -p "$TMP/malicious-backup"
cp "$TMP/restore-backup/database.dump" "$TMP/malicious-backup/database.dump"
ln -s /etc/passwd "$TMP/malicious-link"
tar -czf "$TMP/malicious-backup/uploads.tar.gz" -C "$TMP" malicious-link
(
  cd "$TMP/malicious-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/malicious-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/malicious-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted an archive containing a symbolic link." >&2
  exit 1
fi
[[ ! -e "$TMP/restore-events" ]] || {
  echo "Application was stopped before unsafe archive contents were rejected." >&2
  exit 1
}

# A failed database restore must not restart the application over partial data.
mkdir -p "$TMP/failing-bin"
sed 's/echo database-restored >>/echo database-restore-failed >>/; /echo database-restore-failed >>/a\      exit 42' "$TMP/restore-bin/docker" > "$TMP/failing-bin/docker"
chmod +x "$TMP/failing-bin/docker"
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" PATH="$TMP/failing-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/restore-backup" --yes >/dev/null 2>&1; then
  echo "Restore failure was not propagated." >&2
  exit 1
else
  status=$?
  [[ "$status" -eq 42 ]] || { echo "Unexpected restore failure exit: $status" >&2; exit 1; }
fi
printf 'stop\ndatabase-restore-failed\n' > "$TMP/expected-events"
cmp -s "$TMP/restore-events" "$TMP/expected-events" || {
  echo "Failed restore restarted API/web despite a partial restore." >&2
  exit 1
}

bash -n "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh"
echo "Backup tests passed: checksum guard, backup validation, and service restart orchestration."
