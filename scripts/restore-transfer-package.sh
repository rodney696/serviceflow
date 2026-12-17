#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Использование: bash scripts/restore-transfer-package.sh PACKAGE.tar.gz [--yes]" >&2
  exit 2
fi
PACKAGE="$(realpath "$1")"
AUTO_CONFIRM="${2:-}"
[[ -f "$PACKAGE" ]] || { echo "Пакет переноса не найден." >&2; exit 1; }
[[ -f "$ROOT/.env" ]] || { echo "Сначала настройте .env на новом сервере. Секреты из старого сервера не переносятся." >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }

TMP="$(mktemp -d)"
cleanup(){ rm -rf -- "$TMP"; }
trap cleanup EXIT

echo "Проверяю архив переноса..."
tar -tzf "$PACKAGE" > "$TMP/package-list"
awk '
  /^\// { bad=1 }
  /(^|\/)\.\.(\/|$)/ { bad=1 }
  END { exit bad }
' "$TMP/package-list" || { echo "В архиве обнаружены небезопасные пути." >&2; exit 1; }
tar -tvzf "$PACKAGE" > "$TMP/package-details"
awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" { bad=1 } END { exit bad }' "$TMP/package-details" || {
  echo "В архиве обнаружены ссылки или специальные файлы." >&2; exit 1;
}
tar -xzf "$PACKAGE" -C "$TMP"
[[ -s "$TMP/source.tar" && -s "$TMP/data-backup/database.dump" && -s "$TMP/data-backup/uploads.tar.gz" && -s "$TMP/TRANSFER-SHA256SUMS" ]] || {
  echo "Пакет неполный: отсутствуют исходный код или данные." >&2; exit 1;
}
(cd "$TMP" && sha256sum -c TRANSFER-SHA256SUMS)
(cd "$TMP/data-backup" && sha256sum -c SHA256SUMS)
tar -tf "$TMP/source.tar" > "$TMP/source-list"
tar -tvf "$TMP/source.tar" > "$TMP/source-details"
awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" { bad=1 } END { exit bad }' "$TMP/source-details" || {
  echo "Архив исходного кода содержит ссылки или специальные файлы." >&2; exit 1;
}
awk '
  $0==".env" || $0~/^\.env\// || $0=="Caddyfile" || $0~/^Caddyfile\// { bad=1 }
  /(^|\/)\.\.(\/|$)/ { bad=1 }
  END { exit bad }
' "$TMP/source-list" || { echo "Архив исходного кода содержит запрещённые конфигурационные файлы." >&2; exit 1; }
grep -Eq '(^|/)(id_rsa|id_ed25519|[^/]*[.](pem|key))
COMMIT="$(sed -n 's/^Source commit: //p' "$TMP/transfer-manifest.txt")"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "В манифесте не указан корректный commit." >&2; exit 1; }
echo "Версия ServiceFlow в пакете: $COMMIT"
echo "ВНИМАНИЕ: будут обновлены файлы приложения и заменены база данных и загруженные документы."
echo "Файл .env, локальный Caddyfile и Docker volumes сохраняются. Убедитесь, что домен/IP настроены на новом сервере."
if [[ "$AUTO_CONFIRM" != "--yes" ]]; then
  read -r -p "Введите TRANSFER для подтверждения: " answer
  [[ "$answer" == "TRANSFER" ]] || { echo "Отменено."; exit 1; }
fi

# Preserve host-specific .env and Caddyfile: the source archive contains tracked files only.
tar -xf "$TMP/source.tar" -C "$ROOT"
printf '%s\n' "$COMMIT" > "$ROOT/.serviceflow-source-commit"
chmod 600 "$ROOT/.serviceflow-source-commit"
echo "Собираю контейнеры версии $COMMIT..."
docker compose build api web
docker compose up -d db

ready=0
for _ in $(seq 1 60); do
  if docker compose exec -T db sh -ec 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
[[ "$ready" -eq 1 ]] || { echo "PostgreSQL не перешёл в состояние готовности." >&2; exit 1; }

echo "Сохраняю текущее состояние целевого сервера перед заменой данных..."
bash "$ROOT/scripts/backup.sh"
echo "Восстанавливаю базу и документы..."
bash "$ROOT/scripts/restore.sh" "$TMP/data-backup" --yes
docker compose up -d api web caddy
echo "Настраиваю ежедневные резервные копии и создаю первую копию перенесённых данных..."
bash "$ROOT/scripts/install-backup-schedule.sh"
bash "$ROOT/scripts/backup.sh"
bash "$ROOT/scripts/prune-backups.sh" --apply

echo
echo "Перенос завершён."
echo "Проверьте вход, заявки, документы, права, домен/HTTPS и состояние контейнеров."
echo "Commit исходного пакета: $COMMIT"
echo "Для обновлений на новом сервере используйте release этого commit или свежую официальную версию ServiceFlow."
 "$TMP/source-list" && {
  echo "Архив исходного кода содержит файл, похожий на приватный ключ." >&2; exit 1;
} || true

COMMIT="$(sed -n 's/^Source commit: //p' "$TMP/transfer-manifest.txt")"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "В манифесте не указан корректный commit." >&2; exit 1; }
echo "Версия ServiceFlow в пакете: $COMMIT"
echo "ВНИМАНИЕ: будут обновлены файлы приложения и заменены база данных и загруженные документы."
echo "Файл .env, локальный Caddyfile и Docker volumes сохраняются. Убедитесь, что домен/IP настроены на новом сервере."
if [[ "$AUTO_CONFIRM" != "--yes" ]]; then
  read -r -p "Введите TRANSFER для подтверждения: " answer
  [[ "$answer" == "TRANSFER" ]] || { echo "Отменено."; exit 1; }
fi

# Preserve host-specific .env and Caddyfile: the source archive contains tracked files only.
tar -xf "$TMP/source.tar" -C "$ROOT"
printf '%s\n' "$COMMIT" > "$ROOT/.serviceflow-source-commit"
chmod 600 "$ROOT/.serviceflow-source-commit"
echo "Собираю контейнеры версии $COMMIT..."
docker compose build api web
docker compose up -d db

ready=0
for _ in $(seq 1 60); do
  if docker compose exec -T db sh -ec 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
[[ "$ready" -eq 1 ]] || { echo "PostgreSQL не перешёл в состояние готовности." >&2; exit 1; }

echo "Сохраняю текущее состояние целевого сервера перед заменой данных..."
bash "$ROOT/scripts/backup.sh"
echo "Восстанавливаю базу и документы..."
bash "$ROOT/scripts/restore.sh" "$TMP/data-backup" --yes
docker compose up -d api web caddy
echo "Настраиваю ежедневные резервные копии и создаю первую копию перенесённых данных..."
bash "$ROOT/scripts/install-backup-schedule.sh"
bash "$ROOT/scripts/backup.sh"
bash "$ROOT/scripts/prune-backups.sh" --apply

echo
echo "Перенос завершён."
echo "Проверьте вход, заявки, документы, права, домен/HTTPS и состояние контейнеров."
echo "Commit исходного пакета: $COMMIT"
echo "Для обновлений на новом сервере используйте release этого commit или свежую официальную версию ServiceFlow."
