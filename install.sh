#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker не найден. Установите Docker Engine и Docker Compose plugin." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Не найден Docker Compose plugin." >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "Необходим openssl для генерации секретов." >&2
  exit 1
fi

if [[ ! -f .env ]]; then
  cp .env.example .env
  db_password="$(openssl rand -hex 32)"
  jwt_secret="$(openssl rand -hex 48)"
  setup_token="$(openssl rand -hex 32)"
  sed -i "s|replace-with-a-long-random-database-password|$db_password|" .env
  sed -i "s|replace-with-at-least-32-random-characters|$jwt_secret|" .env
  sed -i "s|replace-with-a-separate-long-one-time-setup-token|$setup_token|" .env
  chmod 600 .env
  echo "Создан .env с уникальными секретами."
else
  echo "Найден существующий .env — настройки и секреты сохранены."
fi

docker compose up -d --build

echo
echo "ServiceFlow запущен."
echo "Откройте в браузере: http://IP_ВАШЕГО_СЕРВЕРА:${WEB_PORT:-8080}"
echo "Токен первоначальной настройки находится в .env (SETUP_TOKEN)."
echo "Не публикуйте сервис без HTTPS reverse proxy и настройки firewall."
