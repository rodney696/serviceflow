#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
command -v git >/dev/null 2>&1 || { echo "Git не найден." >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "Docker не найден." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin не найден." >&2; exit 1; }

BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
while [[ "$BACKUP_ROOT" != "/" && "$BACKUP_ROOT" == */ ]]; do BACKUP_ROOT="${BACKUP_ROOT%/}"; done
[[ ! -L "$BACKUP_ROOT" ]] || { echo "Недопустимый каталог резервных копий: символическая ссылка." >&2; exit 1; }
mkdir -p "$BACKUP_ROOT"
BACKUP_ROOT="$(cd "$BACKUP_ROOT" && pwd -P)"
[[ "$BACKUP_ROOT" != "/" ]] || { echo "Недопустимый каталог резервных копий." >&2; exit 1; }
chmod 700 "$BACKUP_ROOT"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d "$BACKUP_ROOT/.transfer-$STAMP-XXXXXX")"
cleanup(){ rm -rf -- "$WORK"; }
trap cleanup EXIT

echo "Создаю согласованную резервную копию..."
bash "$ROOT/scripts/backup.sh"
BACKUP="$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'serviceflow-[0-9]*' -printf '%T@ %p\n' | sort -nr | head -n1 | cut -d' ' -f2-)"
[[ -n "$BACKUP" && -f "$BACKUP/backup-info.txt" && -f "$BACKUP/SHA256SUMS" ]] || {
  echo "Не найдена полная резервная копия." >&2; exit 1;
}
if [[ -f "$BACKUP/database.dump.age" || -f "$BACKUP/uploads.tar.gz.age" ]]; then
  [[ -f "$BACKUP/database.dump.age" && -f "$BACKUP/uploads.tar.gz.age" &&
     ! -e "$BACKUP/database.dump" && ! -e "$BACKUP/uploads.tar.gz" ]] || {
    echo "Найден неполный или смешанный формат резервной копии." >&2; exit 1;
  }
  PAYLOAD_FILES=(database.dump.age uploads.tar.gz.age)
else
  [[ -f "$BACKUP/database.dump" && -f "$BACKUP/uploads.tar.gz" ]] || {
    echo "Не найдены файлы резервной копии." >&2; exit 1;
  }
  PAYLOAD_FILES=(database.dump uploads.tar.gz)
fi
(cd "$BACKUP" && sha256sum -c SHA256SUMS)

echo "Сохраняю точную версию исходного кода..."
git archive --format=tar HEAD > "$WORK/source.tar"
if tar -tf "$WORK/source.tar" | grep -Eq '(^|/)[.]env($|/)|(^|/)Caddyfile($|/)|(^|/)(id_rsa|id_ed25519|[^/]*[.](pem|key))$'; then
  echo "Отказ: в исходном коде найдены локальные секреты или конфигурация." >&2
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
Contains: tracked source archive, PostgreSQL dump, uploaded documents, manifests and checksums.
Excludes: .env, passwords, JWT/VAPID secrets, host Caddyfile, TLS private keys and Docker volumes.
The destination server must be configured with its own .env and host-specific HTTPS settings.
INFO

mkdir -p "$WORK/data-backup"
cp "$BACKUP/${PAYLOAD_FILES[0]}" "$BACKUP/${PAYLOAD_FILES[1]}" "$BACKUP/backup-info.txt" "$BACKUP/SHA256SUMS" "$WORK/data-backup/"
(
  cd "$WORK"
  sha256sum source.tar transfer-manifest.txt > TRANSFER-SHA256SUMS
)
chmod 600 "$WORK/source.tar" "$WORK/transfer-manifest.txt" "$WORK/TRANSFER-SHA256SUMS" "$WORK/data-backup/"*

PACKAGE="$BACKUP_ROOT/serviceflow-transfer-$STAMP.tar.gz"
tar -czf "$PACKAGE" -C "$WORK" source.tar transfer-manifest.txt TRANSFER-SHA256SUMS data-backup
chmod 600 "$PACKAGE"
(
  cd "$BACKUP_ROOT"
  sha256sum "$(basename "$PACKAGE")" > "$(basename "$PACKAGE").sha256"
)
chmod 600 "$PACKAGE.sha256"
tar -tzf "$PACKAGE" >/dev/null
(cd "$WORK" && sha256sum -c TRANSFER-SHA256SUMS)
(cd "$WORK/data-backup" && sha256sum -c SHA256SUMS)

echo
echo "Переносимый пакет создан: $PACKAGE"
echo "Исходный commit: $COMMIT"
echo "Пакет не содержит .env и секретов. Передавайте архив по защищённому каналу."
