#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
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
    --keep-transfers)\n      [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || { echo "После --keep-transfers укажите целое число от нуля." >&2; exit 2; }\n      TRANSFER_KEEP="$2"; shift 2 ;;\n    --apply) APPLY=1; shift ;;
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

  # Do not let a modified checksum manifest make this root script read
  # arbitrary paths. Accept exactly the three files created by backup.sh.
  if ! awk '
    BEGIN { ok=1; count=0 }
    !/^[0-9a-f]{64}  (database[.]dump|uploads[.]tar[.]gz|backup-info[.]txt)$/ { ok=0 }
    { count++ }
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

# UTC timestamp in the directory name makes lexical order chronological.
if (("${#valid[@]}" > 0)); then
  IFS=$'\n' valid=($(printf '%s\n' "${valid[@]}" | sort))
  unset IFS
fi

count=${#valid[@]}
echo "Каталог копий: $BACKUP_ROOT"
echo "Проверенных копий: $count"
echo "Копий с ошибками (сохраняются для ручной проверки): ${#invalid[@]}"
for dir in "${invalid[@]}"; do
  echo "НЕ ПРОВЕРЕНА — НЕ УДАЛЯЮ: $dir"
done

remove_count=$(( count > KEEP ? count - KEEP : 0 ))
if (( remove_count == 0 )); then
  echo "Удалять нечего: сохраняются все проверенные копии (лимит $KEEP)."
  exit 0
fi

for ((i=0; i<remove_count; i++)); do
  dir="${valid[$i]}"
  if (( APPLY )); then
    echo "Удаляю проверенную старую копию: $dir"
    rm -rf --one-file-system -- "$dir"
  else
    echo "Кандидат на удаление (пока без изменений): $dir"
  fi
done


# Transfer packages are also full data exports. Keep only the newest verified package by default.
transfer_candidates=("$BACKUP_ROOT"/serviceflow-transfer-????????T??????Z.tar.gz)
transfer_valid=()
transfer_invalid=()
for archive in "${transfer_candidates[@]}"; do
  [[ -f "$archive" && ! -L "$archive" ]] || continue
  sidecar="$archive.sha256"
  base="$(basename "$archive")"
  if [[ -L "$sidecar" || ! -f "$sidecar" ]] ||
     ! awk -v expected="$base" 'BEGIN { ok=1; count=0 } $1 !~ /^[0-9a-f]{64}$/ || $2 != expected || NF != 2 { ok=0 } { count++ } END { if (count != 1) ok=0; exit !ok }' "$sidecar" ||
     ! (cd "$BACKUP_ROOT" && sha256sum --status -c "$base.sha256"); then
    transfer_invalid+=("$archive")
    continue
  fi
  transfer_valid+=("$archive")
done
if (("${#transfer_valid[@]}" > 0)); then
  IFS=
else
  echo "Очистка завершена. Сохранено проверенных копий: $KEEP; пакетов переноса: $TRANSFER_KEEP."
fi
\n' transfer_valid=($(printf '%s\n' "${transfer_valid[@]}" | sort))
  unset IFS
fi
transfer_count=${#transfer_valid[@]}
transfer_remove_count=$(( transfer_count > TRANSFER_KEEP ? transfer_count - TRANSFER_KEEP : 0 ))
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
  echo "Очистка завершена. Сохранено проверенных копий: $KEEP."
fi
