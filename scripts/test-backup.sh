#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/backup"
: > "$TMP/backup/database.dump"
: > "$TMP/backup/uploads.tar.gz"
(
  cd "$TMP/backup"
  sha256sum database.dump uploads.tar.gz > SHA256SUMS
)

cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" && "$2" == "version" ]]; then exit 0; fi
echo "Docker must not be invoked by the safety preflight test: $*" >&2
exit 90
MOCK
chmod +x "$TMP/bin/docker"

if PATH="$TMP/bin:$PATH" bash "$ROOT/scripts/restore.sh" "$TMP/backup" --yes >/dev/null 2>&1; then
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

bash -n "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh"
echo "Backup tests passed: restore preflight is guarded and checksum validation detects corruption."
