#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }

BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"
BACKUP_ROOT="$(cd "$BACKUP_ROOT" && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$BACKUP_ROOT/.serviceflow-backup-$STAMP-$$"
DEST="$BACKUP_ROOT/serviceflow-$STAMP"
mkdir -m 700 "$WORK"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

echo "Создаю согласованный логический дамп PostgreSQL..."
docker compose exec -T db sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$WORK/database.dump"
[[ -s "$WORK/database.dump" ]] || { echo "Дамп базы пуст." >&2; exit 1; }

echo "Архивирую загруженные документы..."
BACKUP_DIR="$WORK" docker compose run --rm --no-deps backup "tar -czf /backup/uploads.tar.gz -C /uploads ."
[[ -s "$WORK/uploads.tar.gz" ]] || { echo "Архив документов не создан." >&2; exit 1; }

cat > "$WORK/backup-info.txt" <<INFO
ServiceFlow backup
Created UTC: $STAMP
Database: PostgreSQL custom-format dump
Uploads: Docker volume serviceflow_uploads
INFO
(
  cd "$WORK"
  sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS
)
chmod 600 "$WORK"/*
mv "$WORK" "$DEST"
trap - EXIT
echo
echo "Резервная копия создана: $DEST"
echo "Храните копию отдельно от сервера и защищайте её шифрованием."
