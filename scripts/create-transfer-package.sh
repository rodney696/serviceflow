#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
command -v git >/dev/null 2>&1 || { echo "Git не найден: переносимый пакет должен быть создан из клона репозитория." >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }

BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
mkdir -p "$BACKUP_ROOT"
BACKUP_ROOT="$(cd "$BACKUP_ROOT" && pwd -P)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d "$BACKUP_ROOT/.transfer-$STAMP-XXXXXX")"
cleanup(){ rm -rf -- "$WORK"; }
trap cleanup EXIT

echo "Создаю согласованную резервную копию базы и документов..."
bash "$ROOT/scripts/backup.sh"
BACKUP="$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-[0-9]*' -printf '%T@ %p\n' | sort -nr | head -n1 | cut -d' ' -f2-)"
[[ -n "$BACKUP" && -f "$BACKUP/SHA256SUMS" ]] || { echo "Не удалось найти созданную резервную копию." >&2; exit 1; }
(cd "$BACKUP" && sha256sum -c SHA256SUMS)

backup_bytes="$(du -sb "$BACKUP" | awk '{print $1}')"
available_bytes="$(df -PB1 "$BACKUP_ROOT" | awk 'NR==2 {print $4}')"
required_bytes=$((backup_bytes + 100*1024*1024))
if (( available_bytes < required_bytes )); then
  echo "Недостаточно свободного места для пакета переноса." >&2
  echo "Нужно примерно ещё $((required_bytes/1024/1024)) МиБ свободного места; перенесите пакет на внешний диск/хранилище." >&2
  exit 1
fi

echo "Сохраняю точную версию исходного кода..."
git archive --format=tar HEAD > "$WORK/source.tar"
if tar -tf "$WORK/source.tar" | grep -Eq '(^|/)[.]env$|(^|/)Caddyfile$|(^|/)(id_rsa|id_ed25519|[^/]*[.](pem|key))$'; then
  echo "Отказ: в отслеживаемом исходном коде найдены потенциальные секреты или локальная конфигурация." >&2
  exit 1
fi
[[ -s "$WORK/source.tar" ]] || { echo "Архив исходного кода пуст." >&2; exit 1; }
COMMIT="$(git rev-parse HEAD)"
BRANCH="$(git branch --show-current)"
cat > "$WORK/transfer-manifest.txt" <<INFO
ServiceFlow portable transfer package
Created UTC: $STAMP
Source commit: $COMMIT
Source branch: $BRANCH
Contains: tracked application source, PostgreSQL dump, uploaded documents, checksums.
Excludes: .env, passwords, JWT/VAPID secrets, host Caddyfile, TLS private keys, Docker volumes.
Destination server must have its own .env, hostname/IP and TLS configuration.
INFO
(
  cd "$WORK"
  sha256sum source.tar transfer-manifest.txt > TRANSFER-SHA256SUMS
)
(
  cd "$BACKUP"
  sha256sum database.dump uploads.tar.gz backup-info.txt SHA256SUMS | sed 's/  /  data-backup\//'
) >> "$WORK/SHA256SUMS"
chmod 600 "$WORK"/*

PACKAGE="$BACKUP_ROOT/serviceflow-transfer-$STAMP.tar.gz"
tar -czf "$PACKAGE" -C "$WORK" source.tar transfer-manifest.txt TRANSFER-SHA256SUMS \
  -C "$BACKUP" --transform='s#^\(database.dump\|uploads.tar.gz\|backup-info.txt\|SHA256SUMS\)$#data-backup/\1#' \
  database.dump uploads.tar.gz backup-info.txt SHA256SUMS
chmod 600 "$PACKAGE"
(cd "$BACKUP_ROOT" && sha256sum "$(basename "$PACKAGE")" > "$(basename "$PACKAGE").sha256")
chmod 600 "$PACKAGE.sha256"
tar -tzf "$PACKAGE" >/dev/null
bash "$ROOT/scripts/prune-backups.sh" --apply

echo
echo "Переносимый пакет создан: $PACKAGE"
echo "Исходный commit: $COMMIT"
echo "В пакете нет .env и секретов. Передавайте архив по защищённому каналу."
; then
  echo "Отказ: в отслеживаемом исходном коде найдены потенциальные секреты или локальная конфигурация." >&2
  exit 1
fi
[[ -s "$WORK/source.tar" ]] || { echo "Архив исходного кода пуст." >&2; exit 1; }
COMMIT="$(git rev-parse HEAD)"
BRANCH="$(git branch --show-current)"
cat > "$WORK/transfer-manifest.txt" <<INFO
ServiceFlow portable transfer package
Created UTC: $STAMP
Source commit: $COMMIT
Source branch: $BRANCH
Contains: tracked application source, PostgreSQL dump, uploaded documents, checksums.
Excludes: .env, passwords, JWT/VAPID secrets, host Caddyfile, TLS private keys, Docker volumes.
Destination server must have its own .env, hostname/IP and TLS configuration.
INFO
(
  cd "$WORK"
  sha256sum source.tar transfer-manifest.txt > TRANSFER-SHA256SUMS
)
(
  cd "$BACKUP"
  sha256sum database.dump uploads.tar.gz backup-info.txt SHA256SUMS | sed 's/  /  data-backup\//'
) >> "$WORK/SHA256SUMS"
chmod 600 "$WORK"/*

PACKAGE="$BACKUP_ROOT/serviceflow-transfer-$STAMP.tar.gz"
tar -czf "$PACKAGE" -C "$WORK" source.tar transfer-manifest.txt TRANSFER-SHA256SUMS \
  -C "$BACKUP" --transform='s#^\(database.dump\|uploads.tar.gz\|backup-info.txt\|SHA256SUMS\)$#data-backup/\1#' \
  database.dump uploads.tar.gz backup-info.txt SHA256SUMS
chmod 600 "$PACKAGE"
(cd "$BACKUP_ROOT" && sha256sum "$(basename "$PACKAGE")" > "$(basename "$PACKAGE").sha256")
chmod 600 "$PACKAGE.sha256"
tar -tzf "$PACKAGE" >/dev/null
bash "$ROOT/scripts/prune-backups.sh" --apply

echo
echo "Переносимый пакет создан: $PACKAGE"
echo "Исходный commit: $COMMIT"
echo "В пакете нет .env и секретов. Передавайте архив по защищённому каналу."
