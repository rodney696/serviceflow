#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Запустите установку расписания через sudo." >&2
  exit 1
fi
command -v systemctl >/dev/null 2>&1 || { echo "systemd не найден; ежедневное резервное копирование не настроено." >&2; exit 1; }
[[ -x "$(command -v docker)" ]] || { echo "Docker не найден." >&2; exit 1; }
[[ -f "$ROOT/scripts/backup.sh" && -f "$ROOT/scripts/prune-backups.sh" && -f "$ROOT/scripts/maintenance-cleanup.sh" ]] || { echo "Скрипты резервного копирования не найдены." >&2; exit 1; }

cat > /etc/systemd/system/serviceflow-backup.service <<UNIT
[Unit]
Description=ServiceFlow verified database and uploads backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
User=root
WorkingDirectory=$ROOT
UMask=0077
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
ExecStart=/bin/bash -c 'bash scripts/backup.sh && bash scripts/prune-backups.sh --apply && bash scripts/maintenance-cleanup.sh --apply'
UNIT

cat > /etc/systemd/system/serviceflow-backup.timer <<'UNIT'
[Unit]
Description=Daily ServiceFlow backup and retention cleanup

[Timer]
OnCalendar=*-*-* 02:00:00
Persistent=true
RandomizedDelaySec=15m
Unit=serviceflow-backup.service

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now serviceflow-backup.timer
echo "Ежедневное резервное копирование включено (около 02:00)."
echo "Хранятся три последние корректные локальные копии."
echo "Проверка: systemctl list-timers serviceflow-backup.timer"
