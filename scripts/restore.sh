#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Использование: bash scripts/restore.sh PATH_TO_BACKUP [--yes]" >&2
  exit 2
fi
[[ -d "$1" && ! -L "$1" ]] || {
  echo "Каталог резервной копии не найден или является символической ссылкой." >&2
  exit 1
}
BACKUP="$(cd "$1" && pwd -P)"
AUTO_CONFIRM="${2:-}"
for file in database.dump uploads.tar.gz SHA256SUMS backup-info.txt; do
  [[ ! -L "$BACKUP/$file" ]] || {
    echo "Резервная копия содержит символическую ссылку: $file" >&2
    exit 1
  }
done
[[ -f "$BACKUP/database.dump" && -f "$BACKUP/uploads.tar.gz" && -f "$BACKUP/SHA256SUMS" ]] || {
  echo "Папка не похожа на полную резервную копию ServiceFlow." >&2
  exit 1
}
awk '
  NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ ||
  ($2 != "database.dump" && $2 != "uploads.tar.gz" && $2 != "backup-info.txt") ||
  seen[$2]++ { bad=1 }
  END {
    if (bad || !seen["database.dump"] || !seen["uploads.tar.gz"]) exit 1
    if (seen["backup-info.txt"] > 1) exit 1
  }
' "$BACKUP/SHA256SUMS" || {
  echo "Манифест SHA256SUMS имеет недопустимый формат." >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }
(
  cd "$BACKUP"
  sha256sum -c SHA256SUMS
)

echo "Проверяю структуру дампа и архива до остановки приложения..."
docker compose exec -T db sh -ec 'pg_restore --list' < "$BACKUP/database.dump" >/dev/null
BACKUP_DIR="$BACKUP" docker compose run --rm --no-deps backup "tar -tzf /backup/uploads.tar.gz > /tmp/serviceflow-upload-list && awk 'BEGIN { bad=0 } /^\\// { bad=1 } /(^|\\/)\\.\\.(\\/|$)/ { bad=1 } END { exit bad }' /tmp/serviceflow-upload-list && tar -tvzf /backup/uploads.tar.gz > /tmp/serviceflow-upload-details && awk 'substr(\$0,1,1)!=\"-\" && substr(\$0,1,1)!=\"d\" { bad=1 } END { exit bad }' /tmp/serviceflow-upload-details"

if [[ "$AUTO_CONFIRM" != "--yes" ]]; then
  echo "ВНИМАНИЕ: восстановление заменит текущую базу данных и содержимое хранилища документов."
  read -r -p "Введите RESTORE для подтверждения: " answer
  [[ "$answer" == "RESTORE" ]] || { echo "Отменено."; exit 1; }
fi

services_stopped=0
restore_started=0
restore_complete=0
restart_services() {
  if [[ "$services_stopped" -eq 1 ]]; then
    if [[ "$restore_started" -eq 1 && "$restore_complete" -eq 0 ]]; then
      echo "Восстановление не завершилось. API и веб-интерфейс оставлены остановленными." >&2
    else
      docker compose start api web || echo "Не удалось автоматически запустить API и веб-интерфейс. Выполните: docker compose start api web" >&2
    fi
  fi
}
trap restart_services EXIT

echo "Останавливаю API и веб-интерфейс..."
services_stopped=1
docker compose stop api web
restore_started=1

echo "Восстанавливаю PostgreSQL..."
docker compose exec -T db sh -ec 'pg_restore --clean --if-exists --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$BACKUP/database.dump"

echo "Восстанавливаю документы..."
BACKUP_DIR="$BACKUP" docker compose run --rm --no-deps backup "find /uploads -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -xzf /backup/uploads.tar.gz -C /uploads"

restore_complete=1
echo "Данные восстановлены. API и веб-интерфейс будут запущены автоматически."
