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
  echo "Создан файл .env из примера конфигурации."
fi

ensure_secret() {
  local key="$1"
  local minimum_length="$2"
  local random_bytes="$3"
  local current generated
  current="$(sed -n "s/^${key}=//p" .env | tail -n 1)"
  if [[ -z "$current" || ${#current} -lt "$minimum_length" || "$current" == replace-with-* ]]; then
    generated="$(openssl rand -hex "$random_bytes")"
    local tmp_env
    tmp_env="$(mktemp "${ROOT}/.env.XXXXXX")"
    if ! awk -v key="$key" -v value="$generated" '
      BEGIN { prefix=key "="; found=0 }
      index($0,prefix)==1 { print prefix value; found=1; next }
      { print }
      END { if (!found) print prefix value }
    ' .env > "$tmp_env"; then
      rm -f -- "$tmp_env"
      return 1
    fi
    chmod 600 "$tmp_env"
    mv -f -- "$tmp_env" .env
    echo "Сгенерирован новый секрет: ${key}."
  fi
}

ensure_secret POSTGRES_PASSWORD 32 32
ensure_secret JWT_SECRET 32 48
ensure_secret SETUP_TOKEN 24 32
chmod 600 .env

docker compose up -d --build

web_port="$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)"
web_port="${web_port:-8080}"

echo
echo "ServiceFlow запущен."
echo "Откройте в браузере: http://IP_ВАШЕГО_СЕРВЕРА:${web_port}"
echo "Токен первоначальной настройки находится в .env (SETUP_TOKEN)."
echo "Не публикуйте сервис без HTTPS reverse proxy и настройки firewall."
