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

# Backup must reject a symlinked destination before chmod can affect its target.
mkdir "$TMP/backup-target"
chmod 755 "$TMP/backup-target"
ln -s "$TMP/backup-target" "$TMP/backup-root-link"
if PATH="$TMP/preflight-bin:$PATH" BACKUP_ROOT="$TMP/backup-root-link/" bash "$ROOT/scripts/backup.sh" >/dev/null 2>&1; then
  echo "Backup accepted a symlinked destination directory." >&2
  exit 1
fi
target_mode="$(stat -c '%a' "$TMP/backup-target")"
[[ "$target_mode" == "755" ]] || {
  echo "Backup changed permissions through a symlink before rejecting it." >&2
  exit 1
}

# Restore must reject symlinked backup directories/files and malformed checksum manifests before Docker.
ln -s "$TMP/backup" "$TMP/backup-link"
if PATH="$TMP/preflight-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/backup-link" --yes >/dev/null 2>&1; then
  echo "Restore accepted a symlinked backup directory." >&2
  exit 1
fi
mkdir "$TMP/symlink-backup"
cp "$TMP/backup/database.dump" "$TMP/symlink-backup/database.real"
cp "$TMP/backup/uploads.tar.gz" "$TMP/symlink-backup/uploads.tar.gz"
ln -s database.real "$TMP/symlink-backup/database.dump"
cp "$TMP/backup/SHA256SUMS" "$TMP/symlink-backup/SHA256SUMS"
if PATH="$TMP/preflight-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/symlink-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted a symlinked database dump." >&2
  exit 1
fi
mkdir "$TMP/malformed-backup"
cp "$TMP/backup/database.dump" "$TMP/malformed-backup/database.dump"
cp "$TMP/backup/uploads.tar.gz" "$TMP/malformed-backup/uploads.tar.gz"
printf '../outside  %s\n' "$(printf '%064d' 0)" > "$TMP/malformed-backup/SHA256SUMS"
if PATH="$TMP/preflight-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/malformed-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted a malformed checksum manifest." >&2
  exit 1
fi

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

# Encrypted backup mode must publish only age ciphertext payloads and checksum those exact files.
mkdir -p "$TMP/age-bin"
cat > "$TMP/age-bin/age" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$1" == "-r" ]]; then
  [[ "$2" =~ ^age1[0-9a-z]+$ && "$3" == "-o" ]]
  cp "$5" "$4"
elif [[ "$1" == "-d" ]]; then
  [[ "$2" == "-i" && -f "$3" && "$4" == "-o" ]]
  cp "$6" "$5"
else
  exit 2
fi
MOCK
chmod +x "$TMP/age-bin/age"
: > "$TMP/identity"
chmod 600 "$TMP/identity"
MOCK_ROOT="$TMP" BACKUP_ROOT="$TMP/encrypted-output" BACKUP_AGE_RECIPIENT=age1testrecipient PATH="$TMP/age-bin:$TMP/bin:$PATH" bash "$ROOT/scripts/backup.sh" >/dev/null
ENCRYPTED_BACKUP="$(find "$TMP/encrypted-output" -maxdepth 1 -type d -name 'serviceflow-*' -print -quit)"
[[ -s "$ENCRYPTED_BACKUP/database.dump.age" && -s "$ENCRYPTED_BACKUP/uploads.tar.gz.age" && ! -e "$ENCRYPTED_BACKUP/database.dump" && ! -e "$ENCRYPTED_BACKUP/uploads.tar.gz" ]]
(cd "$ENCRYPTED_BACKUP" && sha256sum -c SHA256SUMS >/dev/null)
grep -q '^Encryption: age ' "$ENCRYPTED_BACKUP/backup-info.txt"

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
      awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" { bad=1 } END { exit bad }' "$MOCK_ROOT/archive-details"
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
if ! MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/restore-backup" --yes >/dev/null 2>"$TMP/restore-trace"; then
  echo "Plaintext restore test failed; shell trace follows:" >&2
  cat "$TMP/restore-trace" >&2
  exit 1
fi
[[ -f "$TMP/restore-uploads/restore-source.txt" && ! -e "$TMP/restore-uploads/old.txt" ]]
printf 'stop\ndatabase-restored\nuploads-restored\nstart\n' > "$TMP/expected-events"
cmp -s "$TMP/restore-events" "$TMP/expected-events" || {
  echo "Successful restore did not restore data and restart services in the expected order." >&2
  exit 1
}

# Encrypted restore must decrypt into a private temporary directory and restore both payloads.
rm -f "$TMP/restore-events"
MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/restore-backup" BACKUP_AGE_IDENTITY="$TMP/identity" PATH="$TMP/age-bin:$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$ENCRYPTED_BACKUP" --yes >/dev/null
[[ -f "$TMP/restore-uploads/document.txt" && ! -e "$TMP/restore-uploads/restore-source.txt" ]]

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

# Reject special files (FIFO/device/socket), even if the archive checksum is valid.
mkdir -p "$TMP/special-backup"
cp "$TMP/restore-backup/database.dump" "$TMP/special-backup/database.dump"
mkfifo "$TMP/special-file"
tar -czf "$TMP/special-backup/uploads.tar.gz" -C "$TMP" special-file
(
  cd "$TMP/special-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/special-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/special-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted an archive containing a special file." >&2
  exit 1
fi
[[ ! -e "$TMP/restore-events" ]] || {
  echo "Application was stopped before special archive entries were rejected." >&2
  exit 1
}

# Reject parent-directory traversal entries before stopping the application.
mkdir -p "$TMP/traversal-backup"
cp "$TMP/restore-backup/database.dump" "$TMP/traversal-backup/database.dump"
tar -czPf "$TMP/traversal-backup/uploads.tar.gz" -C "$TMP" --transform='s|restore-source.txt|../escape|' restore-source.txt
(
  cd "$TMP/traversal-backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)
rm -f "$TMP/restore-events"
if MOCK_ROOT="$TMP" BACKUP_DIR="$TMP/traversal-backup" PATH="$TMP/restore-bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/traversal-backup" --yes >/dev/null 2>&1; then
  echo "Restore accepted an archive containing a parent-directory traversal entry." >&2
  exit 1
fi
[[ ! -e "$TMP/restore-events" ]] || {
  echo "Application was stopped before traversal entries were rejected." >&2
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

# Backup pruning must preview first, retain three valid copies, and never delete a damaged copy.
RETENTION="$TMP/retention"
mkdir -p "$RETENTION"
for stamp in 20261210T010000Z-a 20261211T010000Z-b 20261212T010000Z-c 20261213T010000Z-d 20261214T010000Z-e; do
  dir="$RETENTION/serviceflow-$stamp"
  mkdir -p "$dir"
  printf 'database %s\n' "$stamp" > "$dir/database.dump"
  printf 'uploads %s\n' "$stamp" > "$dir/uploads.tar.gz"
  printf 'backup metadata %s\n' "$stamp" > "$dir/backup-info.txt"
  (cd "$dir" && sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS)
done
damaged="$RETENTION/serviceflow-20261215T010000Z-damaged"
mkdir -p "$damaged"
printf 'database damaged\n' > "$damaged/database.dump"
printf 'uploads damaged\n' > "$damaged/uploads.tar.gz"
printf 'metadata damaged\n' > "$damaged/backup-info.txt"
(cd "$damaged" && sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS)
printf 'corruption\n' >> "$damaged/database.dump"

BACKUP_ROOT="$RETENTION" bash "$ROOT/scripts/prune-backups.sh" --keep 3 --keep-days 1 >/dev/null
[[ "$(find "$RETENTION" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' | wc -l)" -eq 6 ]] || {
  echo "Backup preview unexpectedly deleted files." >&2; exit 1;
}
BACKUP_ROOT="$RETENTION" bash "$ROOT/scripts/prune-backups.sh" --keep 3 --keep-days 1 --apply >/dev/null
[[ "$(find "$RETENTION" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' ! -name '*damaged' | wc -l)" -eq 3 ]] || {
  echo "Backup pruning did not retain exactly three valid copies." >&2; exit 1;
}
[[ -d "$damaged" ]] || { echo "Backup pruning deleted a damaged copy." >&2; exit 1; }

# Encrypted backup directories are valid retention candidates and are not misclassified as damaged.
ENCRYPTED_RETENTION="$TMP/encrypted-retention"
ENCRYPTED_POLICY_BIN="$TMP/encrypted-policy-bin"
mkdir -p "$ENCRYPTED_RETENTION/serviceflow-20261216T010000Z-age" "$ENCRYPTED_POLICY_BIN"
printf 'ciphertext database\n' > "$ENCRYPTED_RETENTION/serviceflow-20261216T010000Z-age/database.dump.age"
printf 'ciphertext uploads\n' > "$ENCRYPTED_RETENTION/serviceflow-20261216T010000Z-age/uploads.tar.gz.age"
printf 'encrypted metadata\n' > "$ENCRYPTED_RETENTION/serviceflow-20261216T010000Z-age/backup-info.txt"
(cd "$ENCRYPTED_RETENTION/serviceflow-20261216T010000Z-age" && sha256sum database.dump.age uploads.tar.gz.age backup-info.txt > SHA256SUMS)
cat > "$ENCRYPTED_POLICY_BIN/docker" <<'MOCK'
#!/usr/bin/env bash
exit 1
MOCK
chmod +x "$ENCRYPTED_POLICY_BIN/docker"
PATH="$ENCRYPTED_POLICY_BIN:$PATH" BACKUP_ROOT="$ENCRYPTED_RETENTION" bash "$ROOT/scripts/prune-backups.sh" --keep 1 --keep-days 1 > "$TMP/encrypted-prune-output"
grep -q 'Проверенных копий: 1' "$TMP/encrypted-prune-output"
# Only the newest verified transfer package is retained; damaged packages are preserved.
for stamp in 20261210T020000Z 20261211T020000Z; do
  package="$RETENTION/serviceflow-transfer-$stamp.tar.gz"
  printf 'portable package %s\n' "$stamp" > "$package"
  (cd "$RETENTION" && sha256sum "$(basename "$package")" > "$(basename "$package").sha256")
done
bad_package="$RETENTION/serviceflow-transfer-20261212T020000Z.tar.gz"
printf 'damaged package\n' > "$bad_package"
printf '%064d  %s\n' 0 "$(basename "$bad_package")" > "$bad_package.sha256"
BACKUP_ROOT="$RETENTION" bash "$ROOT/scripts/prune-backups.sh" --keep 3 --keep-days 1 --keep-transfers 1 --keep-transfers-days 1 --apply >/dev/null
[[ "$(find "$RETENTION" -maxdepth 1 -type f -name 'serviceflow-transfer-*.tar.gz' ! -name '*20261212*' | wc -l)" -eq 1 ]] || {
  echo "Transfer package pruning did not retain exactly one valid package." >&2; exit 1;
}
[[ -f "$bad_package" && -f "$bad_package.sha256" ]] || {
  echo "Transfer package pruning deleted a package with an invalid checksum." >&2; exit 1;
}

# Apply the installation-wide database policy: keep the newest two copies
# regardless of age, and also preserve all verified copies younger than 30 days.
POLICY_ROOT="$TMP/policy-retention"
POLICY_BIN="$TMP/policy-bin"
mkdir -p "$POLICY_ROOT" "$POLICY_BIN"
for age in 45 25 10 5; do
  stamp="$(date -u -d "$age days ago" +%Y%m%dT%H%M%SZ)"
  dir="$POLICY_ROOT/serviceflow-$stamp-policy$age"
  mkdir -p "$dir"
  printf 'database %s\\n' "$age" > "$dir/database.dump"
  printf 'uploads %s\\n' "$age" > "$dir/uploads.tar.gz"
  printf 'metadata %s\\n' "$age" > "$dir/backup-info.txt"
  (cd "$dir" && sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS)
done
cat > "$POLICY_BIN/docker" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" && "$2" == "version" ]]; then exit 0; fi
if [[ "$1" == "compose" && "$2" == "exec" ]]; then
  if [[ "$*" == *"backup_retention_count"* ]]; then echo '2|30'; exit 0; fi
  if [[ "$*" == *"data_purge_audit"* ]]; then echo ''; exit 0; fi
fi
exit 1
MOCK
chmod +x "$POLICY_BIN/docker"
PATH="$POLICY_BIN:$PATH" BACKUP_ROOT="$POLICY_ROOT" bash "$ROOT/scripts/prune-backups.sh" >/dev/null
[[ "$(find "$POLICY_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' | wc -l)" -eq 4 ]] || {
  echo "Configured retention preview unexpectedly deleted backups." >&2; exit 1;
}
PATH="$POLICY_BIN:$PATH" BACKUP_ROOT="$POLICY_ROOT" bash "$ROOT/scripts/prune-backups.sh" --apply >/dev/null
[[ "$(find "$POLICY_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' | wc -l)" -eq 3 ]] || {
  echo "Configured retention did not preserve the newest two plus recent backups." >&2; exit 1;
}
old_policy_backup="$(find "$POLICY_ROOT" -mindepth 1 -maxdepth 1 -type d -name '*policy45')"
[[ -z "$old_policy_backup" ]] || { echo "Configured retention kept a backup older than its age limit." >&2; exit 1; }

# If database policy lookup fails, destructive cleanup must fail closed.
cat > "$POLICY_BIN/docker" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" && "$2" == "version" ]]; then exit 0; fi
exit 1
MOCK
chmod +x "$POLICY_BIN/docker"
policy_count_before="$(find "$POLICY_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' | wc -l)"
if PATH="$POLICY_BIN:$PATH" BACKUP_ROOT="$POLICY_ROOT" bash "$ROOT/scripts/prune-backups.sh" --apply >/dev/null 2>&1; then
  echo "Backup pruning proceeded without a readable database policy." >&2; exit 1;
fi
policy_count_after="$(find "$POLICY_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-*' | wc -l)"
[[ "$policy_count_before" -eq "$policy_count_after" ]] || {
  echo "Backup pruning changed files after policy lookup failed." >&2; exit 1;
}

# Verify the portable package layout and both checksum layers.
PACK_WORK="$TMP/pack-work"
PACK_DATA="$TMP/pack-data"
PACK_EXTRACT="$TMP/pack-extract"
mkdir -p "$PACK_WORK" "$PACK_DATA" "$PACK_EXTRACT"
printf 'source archive\n' > "$PACK_WORK/source.tar"
printf 'transfer manifest\n' > "$PACK_WORK/transfer-manifest.txt"
printf 'database dump\n' > "$PACK_DATA/database.dump"
printf 'uploads archive\n' > "$PACK_DATA/uploads.tar.gz"
printf 'backup info\n' > "$PACK_DATA/backup-info.txt"
(cd "$PACK_DATA" && sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS)
(cd "$PACK_WORK" && sha256sum source.tar transfer-manifest.txt > TRANSFER-SHA256SUMS)
(cd "$PACK_DATA" && sha256sum database.dump uploads.tar.gz backup-info.txt SHA256SUMS | sed 's/  /  data-backup\//') >> "$PACK_WORK/TRANSFER-SHA256SUMS"
tar -czf "$TMP/transfer-test.tar.gz" -C "$PACK_WORK" source.tar transfer-manifest.txt TRANSFER-SHA256SUMS \
  -C "$PACK_DATA" --transform='s#^\(database.dump\|uploads.tar.gz\|backup-info.txt\|SHA256SUMS\)$#data-backup/\1#' \
  database.dump uploads.tar.gz backup-info.txt SHA256SUMS
tar -xzf "$TMP/transfer-test.tar.gz" -C "$PACK_EXTRACT"
(cd "$PACK_EXTRACT" && sha256sum -c TRANSFER-SHA256SUMS)
(cd "$PACK_EXTRACT/data-backup" && sha256sum -c SHA256SUMS)

# A verified post-purge backup invalidates older full backups and transfer packages.
PURGE_TEST="$TMP/purge-retention"
MOCK_BIN="$TMP/mock-bin"
mkdir -p "$PURGE_TEST" "$MOCK_BIN"
old_stamp="$(date -u -d '2 days ago' +%Y%m%dT%H%M%SZ)"
new_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
purge_epoch="$(date -u -d '1 day ago' +%s)"
make_valid_backup(){
  local dir="$1"
  mkdir -p "$dir"
  printf 'database\n' > "$dir/database.dump"
  printf 'uploads\n' > "$dir/uploads.tar.gz"
  printf 'info\n' > "$dir/backup-info.txt"
  (cd "$dir" && sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS)
}
make_valid_backup "$PURGE_TEST/serviceflow-$old_stamp-1"
make_valid_backup "$PURGE_TEST/serviceflow-$new_stamp-2"
old_transfer="$PURGE_TEST/serviceflow-transfer-$old_stamp.tar.gz"
printf 'old transfer package\n' > "$old_transfer"
(cd "$PURGE_TEST" && sha256sum "$(basename "$old_transfer")" > "$(basename "$old_transfer").sha256")
cat > "$MOCK_BIN/docker" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" && "$2" == "version" ]]; then exit 0; fi
if [[ "$1" == "compose" && "$2" == "exec" ]]; then echo "$PURGE_EPOCH"; exit 0; fi
exit 1
MOCK
chmod +x "$MOCK_BIN/docker"
PATH="$MOCK_BIN:$PATH" PURGE_EPOCH="$purge_epoch" BACKUP_ROOT="$PURGE_TEST" bash "$ROOT/scripts/prune-backups.sh" --keep 3 --keep-days 1 --keep-transfers 1 --keep-transfers-days 1 --apply >/dev/null
[[ ! -d "$PURGE_TEST/serviceflow-$old_stamp-1" ]] || { echo "Pre-purge backup was not invalidated." >&2; exit 1; }
[[ -d "$PURGE_TEST/serviceflow-$new_stamp-2" ]] || { echo "Post-purge backup was removed." >&2; exit 1; }
[[ ! -f "$old_transfer" ]] || { echo "Pre-purge transfer package was not invalidated." >&2; exit 1; }

bash -n "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh" "$ROOT/scripts/prune-backups.sh" "$ROOT/scripts/create-transfer-package.sh" "$ROOT/scripts/restore-transfer-package.sh"
echo "Backup tests passed: checksum guard, backup validation, safe pruning, and service restart orchestration."
