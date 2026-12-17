#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APPLY=0
while (($#)); do
  case "$1" in
    --apply) APPLY=1; shift ;;
    -h|--help) echo "Использование: bash scripts/maintenance-cleanup.sh [--apply]"; exit 0 ;;
    *) echo "Неизвестный параметр: $1" >&2; exit 2 ;;
  esac
done

echo "===== ServiceFlow safe maintenance cleanup ====="
echo "Не затрагиваются: PostgreSQL, Docker volumes, uploads, .env, Caddy data и рабочие контейнеры."
echo "Удаляются только остановленные контейнеры старше 7 дней, dangling images, старый build cache,"
echo "системный journal старше 14 дней, apt cache и аварийные временные каталоги старше суток."
echo
docker system df
echo
journalctl --disk-usage 2>/dev/null || true
echo
find "$ROOT/backups" -mindepth 1 -maxdepth 1 -type d -name '.transfer-*' -mmin +1440 -print 2>/dev/null || true

if (( ! APPLY )); then
  echo
  echo "Предварительный просмотр завершён. Для выполнения повторите с --apply."
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Для полной очистки запустите скрипт через sudo." >&2
  exit 1
fi

docker container prune -f --filter until=168h
docker image prune -f
docker builder prune -f --filter until=168h
journalctl --vacuum-time=14d 2>/dev/null || true
if command -v apt-get >/dev/null 2>&1; then apt-get clean; fi
if [[ -d "$ROOT/backups" ]]; then
  find "$ROOT/backups" -mindepth 1 -maxdepth 1 -type d -name '.transfer-*' -mmin +1440 -exec rm -rf --one-file-system -- {} +
fi

echo
echo "Очистка завершена. Рабочие volumes и данные ServiceFlow не затронуты."
docker system df
