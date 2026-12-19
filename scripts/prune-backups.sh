#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
KEEP=3
KEEP_DAYS=30
TRANSFER_KEEP=1
TRANSFER_KEEP_DAYS=30
KEEP_EXPLICIT=0
KEEP_DAYS_EXPLICIT=0
TRANSFER_KEEP_EXPLICIT=0
TRANSFER_KEEP_DAYS_EXPLICIT=0
POLICY_LOADED=0
APPLY=0

usage() {
  cat <<'HELP'
Безопасная очистка старых резервных копий ServiceFlow.
По умолчанию только показывает кандидатов. Для удаления требуется --apply.
Использование: bash scripts/prune-backups.sh [--keep N] [--keep-days N] [--keep-transfers N] [--keep-transfers-days N] [--apply]
HELP
}

while (($#)); do
  case "$1" in
    --keep)
      [[ $# -ge 2 && "$2" =~ ^[1-9][0-9]*$ ]] || { echo "После --keep укажите целое число больше нуля." >&2; exit 2; }
      KEEP="$2"; KEEP_EXPLICIT=1; shift 2 ;;
    --keep-days)
      [[ $# -ge 2 && "$2" =~ ^[1-9][0-9]*$ ]] || { echo "После --keep-days укажите целое число больше нуля." >&2; exit 2; }
      KEEP_DAYS="$2"; KEEP_DAYS_EXPLICIT=1; shift 2 ;;
    --keep-transfers)
      [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || { echo "После --keep-transfers укажите целое число от нуля." >&2; exit 2; }
      TRANSFER_KEEP="$2"; TRANSFER_KEEP_EXPLICIT=1; shift 2 ;;
    --keep-transfers-days)
      [[ $# -ge 2 && "$2" =~ ^[1-9][0-9]*$ ]] || { echo "После --keep-transfers-days укажите целое число больше нуля." >&2; exit 2; }
      TRANSFER_KEEP_DAYS="$2"; TRANSFER_KEEP_DAYS_EXPLICIT=1; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Неизвестный параметр: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -L "$BACKUP_ROOT" ]]; then
  echo "Отказ: каталог резервных копий не должен быть символической ссылкой." >&2
  exit 1
fi
mkdir -p "$BACKUP_ROOT"
BACKUP_ROOT="$(cd "$BACKUP_ROOT" && pwd -P)"
[[ "$BACKUP_ROOT" != "/" ]] || { echo "Отказ: корневой каталог недопустим." >&2; exit 1; }

# Backup retention is installation-wide. For multi-organization instances use
# the most conservative (largest) values configured by any organization.
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  policy="$(docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT COALESCE(MAX(backup_retention_count),3)::text || chr(124) || COALESCE(MAX(backup_retention_days),30)::text FROM organization_settings"' 2>/dev/null | tr -d '\r' || true)"
  if [[ "$policy" =~ ^([1-9][0-9]*)\|([1-9][0-9]*)$ ]]; then
    POLICY_LOADED=1
    (( KEEP_EXPLICIT )) || KEEP="${BASH_REMATCH[1]}"
    (( KEEP_DAYS_EXPLICIT )) || KEEP_DAYS="${BASH_REMATCH[2]}"
  else
    echo "Не удалось прочитать политику резервного копирования из БД; применяю безопасные значения по умолчанию (3 копии, 30 дней)." >&2
  fi
fi
if (( ! POLICY_LOADED )); then
  if (( APPLY && (!KEEP_EXPLICIT || !KEEP_DAYS_EXPLICIT) )); then
    echo "Отказ от удаления: не удалось прочитать политику хранения из БД. Проверьте PostgreSQL или явно укажите --keep и --keep-days." >&2
    exit 1
  fi
  echo "Политика из БД недоступна; использую безопасные значения по умолчанию для предварительного просмотра." >&2
fi
(( TRANSFER_KEEP_EXPLICIT )) || TRANSFER_KEEP=1
(( TRANSFER_KEEP_DAYS_EXPLICIT )) || TRANSFER_KEEP_DAYS="$KEEP_DAYS"
NOW_EPOCH="$(date -u +%s)"
BACKUP_CUTOFF="$((NOW_EPOCH - KEEP_DAYS * 86400))"
TRANSFER_CUTOFF="$((NOW_EPOCH - TRANSFER_KEEP_DAYS * 86400))"

shopt -s nullglob
candidates=("$BACKUP_ROOT"/serviceflow-????????T??????Z-*)
valid=()
invalid=()

for dir in "${candidates[@]}"; do
  [[ -d "$dir" && ! -L "$dir" ]] || continue
  name="$(basename "$dir")"
  [[ "$name" =~ ^serviceflow-[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9._-]+$ ]] || continue

  db_file="database.dump"
  uploads_file="uploads.tar.gz"
  if [[ -e "$dir/database.dump.age" || -e "$dir/uploads.tar.gz.age" ]]; then
    db_file="database.dump.age"
    uploads_file="uploads.tar.gz.age"
  fi
  if [[ -L "$dir/SHA256SUMS" || ! -f "$dir/SHA256SUMS" ||
        -L "$dir/$db_file" || ! -f "$dir/$db_file" ||
        -L "$dir/$uploads_file" || ! -f "$dir/$uploads_file" ||
        -L "$dir/backup-info.txt" || ! -f "$dir/backup-info.txt" ||
        -e "$dir/${db_file%.age}" && "$db_file" == *.age ||
        -e "$dir/${uploads_file%.age}" && "$uploads_file" == *.age ]]; then
    invalid+=("$dir")
    continue
  fi

  # Accept exactly one known plaintext or encrypted payload pair plus metadata.
  if ! awk -v db="$db_file" -v uploads="$uploads_file" '
    BEGIN { ok=1; count=0 }
    {
      if (NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ ||
          ($2 != db && $2 != uploads && $2 != "backup-info.txt") ||
          seen[$2]++) ok=0
      count++
    }
    END { if (count != 3 || !seen[db] || !seen[uploads] || !seen["backup-info.txt"]) ok=0; exit !ok }
  ' "$dir/SHA256SUMS"; then
    invalid+=("$dir")
    continue
  fi

  if (cd "$dir" && sha256sum --status -c SHA256SUMS); then
    valid+=("$dir")
  else
    invalid+=("$dir")
  fi
done

if (("${#valid[@]}" > 0)); then
  mapfile -t valid < <(printf '%s\n' "${valid[@]}" | sort)
fi

stamp_to_epoch(){
  local stamp="$1"
  date -u -d "${stamp:0:8} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2}" +%s 2>/dev/null || printf '0'
}

# After data is purged, old full backups and transfer packages must not retain it forever.
# Only invalidate them after a verified post-purge backup exists.
LAST_PURGE_EPOCH=""
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  LAST_PURGE_EPOCH="$(docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT floor(extract(epoch from max(created_at)))::bigint FROM data_purge_audit WHERE action = chr(112)||chr(117)||chr(114)||chr(103)||chr(101)||chr(100)"' 2>/dev/null | tr -d '\r' || true)"
fi
[[ "$LAST_PURGE_EPOCH" =~ ^[0-9]+$ ]] || LAST_PURGE_EPOCH=""
POST_PURGE_BACKUP_FOUND=0
if [[ -n "$LAST_PURGE_EPOCH" ]]; then
  for dir in "${valid[@]}"; do
    name="$(basename "$dir")"
    backup_epoch="$(stamp_to_epoch "${name#serviceflow-}")"
    if (( backup_epoch >= LAST_PURGE_EPOCH )); then POST_PURGE_BACKUP_FOUND=1; break; fi
  done
fi
if [[ -n "$LAST_PURGE_EPOCH" && "$POST_PURGE_BACKUP_FOUND" -eq 1 ]]; then
  retained=()
  for dir in "${valid[@]}"; do
    name="$(basename "$dir")"
    backup_epoch="$(stamp_to_epoch "${name#serviceflow-}")"
    if (( backup_epoch < LAST_PURGE_EPOCH )); then
      if (( APPLY )); then
        echo "Удаляю проверенную копию, созданную до окончательной очистки данных: $dir"
        rm -rf --one-file-system -- "$dir"
      else
        echo "Кандидат на удаление (содержит данные до очистки): $dir"
      fi
    else
      retained+=("$dir")
    fi
  done
  valid=("${retained[@]}")
elif [[ -n "$LAST_PURGE_EPOCH" ]]; then
  echo "Есть окончательная очистка данных, но проверенной копии после неё пока нет; старые копии сохраняются."
fi

echo "Каталог копий: $BACKUP_ROOT"
echo "Проверенных копий: ${#valid[@]}"
echo "Копий с ошибками (сохраняются для ручной проверки): ${#invalid[@]}"
for dir in "${invalid[@]}"; do
  echo "НЕ ПРОВЕРЕНА — НЕ УДАЛЯЮ: $dir"
done

for ((i=0; i<${#valid[@]}; i++)); do
  dir="${valid[$i]}"
  name="$(basename "$dir")"
  backup_epoch="$(stamp_to_epoch "${name#serviceflow-}")"
  # Always preserve the newest KEEP copies. Older copies expire after KEEP_DAYS.
  if (( i < ${#valid[@]} - KEEP && backup_epoch < BACKUP_CUTOFF )); then
    if (( APPLY )); then
      echo "Удаляю проверенную копию старше $KEEP_DAYS дней: $dir"
      rm -rf --one-file-system -- "$dir"
    else
      echo "Кандидат на удаление (старше $KEEP_DAYS дней): $dir"
    fi
  else
    echo "Сохраняю проверенную копию: $dir"
  fi
done

# Transfer packages are full data exports too; keep only the newest verified package by default.
transfer_candidates=("$BACKUP_ROOT"/serviceflow-transfer-????????T??????Z.tar.gz)
transfer_valid=()
transfer_invalid=()
for archive in "${transfer_candidates[@]}"; do
  [[ -f "$archive" && ! -L "$archive" ]] || continue
  sidecar="$archive.sha256"
  base="$(basename "$archive")"
  if [[ -L "$sidecar" || ! -f "$sidecar" ]] ||
     ! awk -v expected="$base" '
       BEGIN { ok=1; count=0 }
       { if (NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ || $2 != expected) ok=0; count++ }
       END { if (count != 1) ok=0; exit !ok }
     ' "$sidecar" ||
     ! (cd "$BACKUP_ROOT" && sha256sum --status -c "$base.sha256"); then
    transfer_invalid+=("$archive")
    continue
  fi
  if [[ -n "$LAST_PURGE_EPOCH" && "$POST_PURGE_BACKUP_FOUND" -eq 1 ]]; then
    package_stamp="${base#serviceflow-transfer-}"
    package_epoch="$(stamp_to_epoch "$package_stamp")"
    if (( package_epoch < LAST_PURGE_EPOCH )); then
      if (( APPLY )); then
        echo "Удаляю пакет переноса, созданный до окончательной очистки данных: $archive"
        rm -f -- "$archive" "$sidecar"
      else
        echo "Кандидат на удаление (пакет содержит данные до очистки): $archive"
      fi
      continue
    fi
  fi
  transfer_valid+=("$archive")
done

if (("${#transfer_valid[@]}" > 0)); then
  mapfile -t transfer_valid < <(printf '%s\n' "${transfer_valid[@]}" | sort)
fi
for archive in "${transfer_invalid[@]}"; do
  echo "ПАКЕТ ПЕРЕНОСА НЕ ПРОВЕРЕН — НЕ УДАЛЯЮ: $archive"
done
for ((i=0; i<${#transfer_valid[@]}; i++)); do
  archive="${transfer_valid[$i]}"
  base="$(basename "$archive")"
  package_epoch="$(stamp_to_epoch "${base#serviceflow-transfer-}")"
  if (( i < ${#transfer_valid[@]} - TRANSFER_KEEP && package_epoch < TRANSFER_CUTOFF )); then
    if (( APPLY )); then
      echo "Удаляю проверенный пакет переноса старше $TRANSFER_KEEP_DAYS дней: $archive"
      rm -f -- "$archive" "$archive.sha256"
    else
      echo "Кандидат на удаление (пакет переноса старше $TRANSFER_KEEP_DAYS дней): $archive"
    fi
  else
    echo "Сохраняю проверенный пакет переноса: $archive"
  fi
done

if (( ! APPLY )); then
  echo "Это предварительный просмотр. Для выполнения повторите команду с --apply."
else
  echo "Очистка завершена. Минимум последних копий: $KEEP; срок хранения: $KEEP_DAYS дней; пакетов переноса: $TRANSFER_KEEP (срок $TRANSFER_KEEP_DAYS дней)."
fi
