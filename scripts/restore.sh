#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Использование: bash scripts/restore.sh PATH_TO_BACKUP [--yes]" >&2
  exit 2
fi
BACKUP="$(cd "$1" && pwd)"
AUTO_CONFIRM="${2:-}"
[[ -f "$BACKUP/database.dump" && -f "$BACKUP/uploads.tar.gz" && -f "$BACKUP/SHA256SUMS" ]] || {
  echo "Папка не похожа на полную резервную копию ServiceFlow." >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }
(
  cd "$BACKUP"
  sha256sum -c SHA256SUMS
)

if [[ "$AUTO_CONFIRM" != "--yes" ]]; then
  echo "ВНИМАНИЕ: восстановление заменит текущую базу данных и содержимое хранилища документов."
  read -r -p "Введите RESTORE для подтверждения: " answer
  [[ "$answer" == "RESTORE" ]] || { echo "Отменено."; exit 1; }
fi

echo "Останавливаю API и веб-интерфейс..."
docker compose stop api web

restore_complete=0
restart_services() {
  if [[ "$restore_complete" -eq 1 ]]; then
    docker compose start api web
  else
    echo "Восстановление не завершилось. API и веб-интерфейс оставлены остановленными." >&2
  fi
}
trap restart_services EXIT

echo "Восстанавливаю PostgreSQL..."
docker compose exec -T db sh -ec 'pg_restore --clean --if-exists --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$BACKUP/database.dump"

echo "Восстанавливаю документы..."
BACKUP_DIR="$BACKUP" docker compose run --rm --no-deps backup "find /uploads -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -xzf /backup/uploads.tar.gz -C /uploads"

restore_complete=1
echo "Данные восстановлены. Запускаю API и веб-интерфейс..."
