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
[[ -f "$PACKAGE" && ! -L "$PACKAGE" ]] || { echo "Пакет переноса не найден или является ссылкой." >&2; exit 1; }
[[ -f "$ROOT/.env" ]] || { echo "Сначала настройте собственный .env на новом сервере." >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }
SIDECAR="$PACKAGE.sha256"
[[ -f "$SIDECAR" && ! -L "$SIDECAR" ]] || { echo "Не найден файл контрольной суммы пакета: $SIDECAR" >&2; exit 1; }
(cd "$(dirname "$PACKAGE")" && sha256sum --check "$(basename "$SIDECAR")")

TMP="$(mktemp -d)"
cleanup(){ rm -rf -- "$TMP"; }
trap cleanup EXIT

echo "Проверяю структуру пакета до изменения сервера..."
tar -tzf "$PACKAGE" > "$TMP/package-list"
awk '/^\// {bad=1} /(^|\/)\.\.(\/|$)/ {bad=1} END {exit bad}' "$TMP/package-list" || {
  echo "В архиве обнаружены небезопасные пути." >&2; exit 1;
}
tar -tvzf "$PACKAGE" > "$TMP/package-details"
awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" {bad=1} END {exit bad}' "$TMP/package-details" || {
  echo "В архиве обнаружены ссылки или специальные файлы." >&2; exit 1;
}
tar -xzf "$PACKAGE" -C "$TMP"
[[ -s "$TMP/source.tar" && -s "$TMP/transfer-manifest.txt" && -s "$TMP/TRANSFER-SHA256SUMS" &&
   -s "$TMP/data-backup/backup-info.txt" && -s "$TMP/data-backup/SHA256SUMS" ]] || {
  echo "Пакет неполный." >&2; exit 1;
}
if [[ -s "$TMP/data-backup/database.dump.age" || -s "$TMP/data-backup/uploads.tar.gz.age" ]]; then
  [[ -s "$TMP/data-backup/database.dump.age" && -s "$TMP/data-backup/uploads.tar.gz.age" &&
     ! -e "$TMP/data-backup/database.dump" && ! -e "$TMP/data-backup/uploads.tar.gz" ]] || {
    echo "Пакет содержит неполный или смешанный формат резервной копии." >&2; exit 1;
  }
else
  [[ -s "$TMP/data-backup/database.dump" && -s "$TMP/data-backup/uploads.tar.gz" ]] || {
    echo "В пакете отсутствуют файлы резервной копии." >&2; exit 1;
  }
fi
(cd "$TMP" && sha256sum -c TRANSFER-SHA256SUMS)
(cd "$TMP/data-backup" && sha256sum -c SHA256SUMS)

tar -tf "$TMP/source.tar" > "$TMP/source-list"
tar -tvf "$TMP/source.tar" > "$TMP/source-details"
awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" {bad=1} END {exit bad}' "$TMP/source-details" || {
  echo "Архив исходного кода содержит ссылки или специальные файлы." >&2; exit 1;
}
awk '
  /^\// {bad=1}
  /(^|\/)\.\.(\/|$)/ {bad=1}
  $0==".env" || $0~/^\.env\// || $0=="Caddyfile" || $0~/^Caddyfile\// {bad=1}
  /(^|\/)(id_rsa|id_ed25519|[^/]*[.](pem|key))$/ {bad=1}
  END {exit bad}
' "$TMP/source-list" || { echo "Исходный архив содержит запрещённую конфигурацию или потенциальный ключ." >&2; exit 1; }

COMMIT="$(sed -n 's/^Source commit: //p' "$TMP/transfer-manifest.txt")"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "В манифесте отсутствует корректный commit." >&2; exit 1; }
echo "Версия ServiceFlow в пакете: $COMMIT"
echo "ВНИМАНИЕ: будут заменены файлы приложения, база данных и загруженные документы."
echo "Собственный .env, Caddyfile и Docker volumes сохраняются."
if [[ "$AUTO_CONFIRM" != "--yes" ]]; then
  read -r -p "Введите TRANSFER для подтверждения: " answer
  [[ "$answer" == "TRANSFER" ]] || { echo "Отменено."; exit 1; }
fi

echo "Сохраняю текущее состояние целевого сервера перед переносом..."
bash "$ROOT/scripts/backup.sh"

# Extract only after a verified target backup exists. The archive excludes host secrets.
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

echo "Восстанавливаю базу и документы..."
bash "$ROOT/scripts/restore.sh" "$TMP/data-backup" --yes
docker compose up -d api web caddy

echo "Настраиваю ежедневное резервное копирование..."
bash "$ROOT/scripts/install-backup-schedule.sh"
bash "$ROOT/scripts/backup.sh"
echo
echo "Перенос завершён."
echo "Проверьте вход, заявки, документы, права, домен/HTTPS и состояние контейнеров."
echo "Commit исходного пакета: $COMMIT"
