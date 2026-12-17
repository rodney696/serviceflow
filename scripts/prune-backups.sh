#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
KEEP=3
TRANSFER_KEEP=1
APPLY=0

usage() {
  cat <<'HELP'
Безопасная очистка старых резервных копий ServiceFlow.
По умолчанию только показывает кандидатов. Для удаления требуется --apply.
Использование: bash scripts/prune-backups.sh [--keep N] [--keep-transfers N] [--apply]
HELP
}

while (($#)); do
  case "$1" in
    --keep)
      [[ $# -ge 2 && "$2" =~ ^[1-9][0-9]*$ ]] || { echo "После --keep укажите целое число больше нуля." >&2; exit 2; }
      KEEP="$2"; shift 2 ;;
    --keep-transfers)
      [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || { echo "После --keep-transfers укажите целое число от нуля." >&2; exit 2; }
      TRANSFER_KEEP="$2"; shift 2 ;;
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

shopt -s nullglob
candidates=("$BACKUP_ROOT"/serviceflow-????????T??????Z-*)
valid=()
invalid=()

for dir in "${candidates[@]}"; do
  [[ -d "$dir" && ! -L "$dir" ]] || continue
  name="$(basename "$dir")"
  [[ "$name" =~ ^serviceflow-[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9._-]+$ ]] || continue

  if [[ -L "$dir/SHA256SUMS" || ! -f "$dir/SHA256SUMS" ||
        -L "$dir/database.dump" || ! -f "$dir/database.dump" ||
        -L "$dir/uploads.tar.gz" || ! -f "$dir/uploads.tar.gz" ||
        -L "$dir/backup-info.txt" || ! -f "$dir/backup-info.txt" ]]; then
    invalid+=("$dir")
    continue
  fi

  # Accept exactly the three expected filenames; never trust paths from the manifest.
  if ! awk '
    BEGIN { ok=1; count=0 }
    {
      if (NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ ||
          ($2 != "database.dump" && $2 != "uploads.tar.gz" && $2 != "backup-info.txt") ||
          seen[$2]++) ok=0
      count++
    }
    END { if (count != 3) ok=0; exit !ok }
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

remove_count=$(( ${#valid[@]} > KEEP ? ${#valid[@]} - KEEP : 0 ))
for ((i=0; i<remove_count; i++)); do
  dir="${valid[$i]}"
  if (( APPLY )); then
    echo "Удаляю проверенную старую копию: $dir"
    rm -rf --one-file-system -- "$dir"
  else
    echo "Кандидат на удаление (пока без изменений): $dir"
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
transfer_remove_count=$(( ${#transfer_valid[@]} > TRANSFER_KEEP ? ${#transfer_valid[@]} - TRANSFER_KEEP : 0 ))
for archive in "${transfer_invalid[@]}"; do
  echo "ПАКЕТ ПЕРЕНОСА НЕ ПРОВЕРЕН — НЕ УДАЛЯЮ: $archive"
done
for ((i=0; i<transfer_remove_count; i++)); do
  archive="${transfer_valid[$i]}"
  if (( APPLY )); then
    echo "Удаляю старый проверенный пакет переноса: $archive"
    rm -f -- "$archive" "$archive.sha256"
  else
    echo "Кандидат на удаление (пока без изменений): $archive"
  fi
done

if (( ! APPLY )); then
  echo "Это предварительный просмотр. Для выполнения повторите команду с --apply."
else
  echo "Очистка завершена. Сохранено проверенных копий: $KEEP; пакетов переноса: $TRANSFER_KEEP."
fi
