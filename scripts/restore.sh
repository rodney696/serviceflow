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
for file in database.dump uploads.tar.gz database.dump.age uploads.tar.gz.age SHA256SUMS backup-info.txt; do
  [[ ! -L "$BACKUP/$file" ]] || {
    echo "Резервная копия содержит символическую ссылку: $file" >&2
    exit 1
  }
done

if [[ -f "$BACKUP/database.dump.age" || -f "$BACKUP/uploads.tar.gz.age" ]]; then
  [[ -f "$BACKUP/database.dump.age" && -f "$BACKUP/uploads.tar.gz.age" &&
     ! -e "$BACKUP/database.dump" && ! -e "$BACKUP/uploads.tar.gz" ]] || {
    echo "Зашифрованная копия неполная или содержит смешанные форматы payload." >&2; exit 1;
  }
  DATABASE_FILE="database.dump.age"
  UPLOADS_FILE="uploads.tar.gz.age"
  ENCRYPTED=1
else
  [[ -f "$BACKUP/database.dump" && -f "$BACKUP/uploads.tar.gz" ]] || {
    echo "Папка не похожа на полную резервную копию ServiceFlow." >&2; exit 1;
  }
  DATABASE_FILE="database.dump"
  UPLOADS_FILE="uploads.tar.gz"
  ENCRYPTED=0
fi
[[ -f "$BACKUP/SHA256SUMS" ]] || { echo "Не найден SHA256SUMS." >&2; exit 1; }

awk -v db="$DATABASE_FILE" -v uploads="$UPLOADS_FILE" '
  NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ ||
  ($2 != db && $2 != uploads && $2 != "backup-info.txt") ||
  seen[$2]++ { bad=1 }
  END {
    if (bad || !seen[db] || !seen[uploads]) exit 1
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

RESTORE_TMP="$(mktemp -d)"
chmod 700 "$RESTORE_TMP"
cleanup_restore_tmp(){ rm -rf -- "$RESTORE_TMP"; }
trap cleanup_restore_tmp EXIT

if (( ENCRYPTED )); then
  command -v age >/dev/null 2>&1 || { echo "Для этой копии необходим age." >&2; exit 1; }
  IDENTITY="${BACKUP_AGE_IDENTITY:-}"
  [[ -n "$IDENTITY" && -f "$IDENTITY" && ! -L "$IDENTITY" ]] || {
    echo "Укажите путь к приватному ключу через BACKUP_AGE_IDENTITY. Ключ не должен находиться в резервной копии." >&2
    exit 1
  }
  IDENTITY_MODE="$(stat -c '%a' -- "$IDENTITY")" || exit 1
  [[ "$IDENTITY_MODE" =~ ^[0-7]{3,4}$ ]] && (( (8#$IDENTITY_MODE & 077) == 0 )) || {
    echo "Приватный ключ должен быть доступен только владельцу (например, chmod 600)." >&2
    exit 1
  }
  echo "Расшифровываю резервную копию во временный закрытый каталог..."
  age -d -i "$IDENTITY" -o "$RESTORE_TMP/database.dump" "$BACKUP/$DATABASE_FILE"
  age -d -i "$IDENTITY" -o "$RESTORE_TMP/uploads.tar.gz" "$BACKUP/$UPLOADS_FILE"
  [[ -s "$RESTORE_TMP/database.dump" && -s "$RESTORE_TMP/uploads.tar.gz" ]] || {
    echo "Расшифрованные файлы пусты или повреждены." >&2; exit 1;
  }
else
  echo "ВНИМАНИЕ: восстанавливается незашифрованная резервная копия." >&2
  cp "$BACKUP/database.dump" "$RESTORE_TMP/database.dump"
  cp "$BACKUP/uploads.tar.gz" "$RESTORE_TMP/uploads.tar.gz"
fi
chmod 600 "$RESTORE_TMP/database.dump" "$RESTORE_TMP/uploads.tar.gz"

echo "Проверяю структуру дампа и архива до остановки приложения..."
docker compose exec -T db sh -ec 'pg_restore --list' < "$RESTORE_TMP/database.dump" >/dev/null
BACKUP_DIR="$RESTORE_TMP" docker compose run --rm --no-deps --entrypoint sh backup -ec 'tar -tzf /backup/uploads.tar.gz > /tmp/serviceflow-upload-list && awk '\''/^\// { bad=1 } /(^|\/)\.\.(\/|$)/ { bad=1 } END { exit bad }'\'' /tmp/serviceflow-upload-list && tar -tvzf /backup/uploads.tar.gz > /tmp/serviceflow-upload-details && awk '\''substr($0,1,1)!="-" && substr($0,1,1)!="d" { bad=1 } END { exit bad }'\'' /tmp/serviceflow-upload-details'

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
trap 'restart_services; cleanup_restore_tmp' EXIT

echo "Останавливаю API и веб-интерфейс..."
services_stopped=1
docker compose stop api web
restore_started=1

echo "Восстанавливаю PostgreSQL..."
docker compose exec -T db sh -ec 'pg_restore --clean --if-exists --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$RESTORE_TMP/database.dump"

echo "Восстанавливаю документы..."
BACKUP_DIR="$RESTORE_TMP" docker compose run --rm --no-deps backup "find /uploads -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -xzf /backup/uploads.tar.gz -C /uploads"

restore_complete=1
echo "Данные восстановлены. API и веб-интерфейс будут запущены автоматически."
