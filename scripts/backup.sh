#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }

BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
while [[ "$BACKUP_ROOT" != "/" && "$BACKUP_ROOT" == */ ]]; do BACKUP_ROOT="${BACKUP_ROOT%/}"; done
if [[ -L "$BACKUP_ROOT" ]]; then
  echo "Отказ: каталог резервных копий не должен быть символической ссылкой." >&2
  exit 1
fi
mkdir -p "$BACKUP_ROOT"
BACKUP_ROOT="$(cd "$BACKUP_ROOT" && pwd -P)"
[[ "$BACKUP_ROOT" != "/" ]] || { echo "Отказ: корневой каталог недопустим." >&2; exit 1; }
chmod 700 "$BACKUP_ROOT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$BACKUP_ROOT/.serviceflow-backup-$STAMP-$$"
DEST="$BACKUP_ROOT/serviceflow-$STAMP-$BASHPID"
mkdir -m 700 "$WORK"

services_quiesced=0
cleanup() {
  local status=$?
  if [[ "$services_quiesced" -eq 1 ]]; then
    echo "Запускаю API и веб-интерфейс..."
    docker compose start api web || {
      echo "Не удалось автоматически запустить API и веб-интерфейс. Выполните: docker compose start api web" >&2
      status=1
    }
  fi
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

# Stop all application writes so the database dump and uploaded files represent
# the same point in time. PostgreSQL remains running while pg_dump executes.
echo "Приостанавливаю API и веб-интерфейс для согласованной резервной копии..."
services_quiesced=1
docker compose stop api web

echo "Создаю логический дамп PostgreSQL..."
docker compose exec -T db sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$WORK/database.dump"
[[ -s "$WORK/database.dump" ]] || { echo "Дамп базы пуст." >&2; exit 1; }
docker compose exec -T db sh -ec 'pg_restore --list' < "$WORK/database.dump" >/dev/null

echo "Архивирую загруженные документы..."
BACKUP_DIR="$WORK" docker compose run --rm --no-deps backup "tar -czf /backup/uploads.tar.gz -C /uploads ."
[[ -s "$WORK/uploads.tar.gz" ]] || { echo "Архив документов не создан." >&2; exit 1; }
BACKUP_DIR="$WORK" docker compose run --rm --no-deps backup "tar -tzf /backup/uploads.tar.gz >/dev/null"

cat > "$WORK/backup-info.txt" <<INFO
ServiceFlow backup
Created UTC: $STAMP
Database: PostgreSQL custom-format dump (validated with pg_restore --list)
Uploads: Docker volume serviceflow_uploads (validated with tar -tzf)
Application writes paused during backup: yes
INFO
(
  cd "$WORK"
  sha256sum database.dump uploads.tar.gz backup-info.txt > SHA256SUMS
)
chmod 600 "$WORK"/*
mv "$WORK" "$DEST"
echo
echo "Резервная копия создана и проверена: $DEST"
echo "Храните копию отдельно от сервера и защищайте её шифрованием."
