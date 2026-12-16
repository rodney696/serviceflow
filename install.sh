#!/usr/bin/env bash
set -Eeuo pipefail

REPO_URL="${SERVICEFLOW_REPO_URL:-https://github.com/rodney696/serviceflow.git}"
REPO_BRANCH="${SERVICEFLOW_REPO_BRANCH:-main}"
INSTALL_DIR="${SERVICEFLOW_INSTALL_DIR:-/opt/serviceflow}"
DOCKER_INSTALL_URL="https://get.docker.com"

log() { printf '\n[ServiceFlow] %s\n' "$*"; }
die() { printf '\n[ServiceFlow] ОШИБКА: %s\n' "$*" >&2; exit 1; }

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  die "Запустите от root: curl -fsSL https://raw.githubusercontent.com/rodney696/serviceflow/main/install.sh | sudo bash"
fi
[[ "$(uname -s)" == "Linux" ]] || die "Поддерживаются Linux-серверы. Windows: используйте WSL2 с Linux; macOS как сервер пока не поддерживается."

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  log "Обнаружена ОС: ${PRETTY_NAME:-Linux}"
else
  die "Не удалось определить дистрибутив: отсутствует /etc/os-release."
fi

install_packages() {
  local packages=("$@")
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y "${packages[@]}"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y "${packages[@]}"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y "${packages[@]}"
  elif command -v zypper >/dev/null 2>&1; then
    zypper --non-interactive install "${packages[@]}"
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache "${packages[@]}"
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm "${packages[@]}"
  else
    die "Не найден поддерживаемый пакетный менеджер (apt, dnf, yum, zypper, apk или pacman)."
  fi
}

missing=()
command -v git >/dev/null 2>&1 || missing+=(git)
command -v openssl >/dev/null 2>&1 || missing+=(openssl)
command -v curl >/dev/null 2>&1 || missing+=(curl)
command -v update-ca-certificates >/dev/null 2>&1 || missing+=(ca-certificates)
if ((${#missing[@]} > 0)); then
  log "Устанавливаю необходимые системные пакеты: ${missing[*]}"
  install_packages "${missing[@]}"
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  log "Docker Engine или Docker Compose plugin не найден. Запускаю официальный установщик Docker."
  command -v curl >/dev/null 2>&1 || die "Для установки Docker необходим curl."
  curl -fsSL "$DOCKER_INSTALL_URL" -o /tmp/serviceflow-docker-install.sh
  sh /tmp/serviceflow-docker-install.sh
  rm -f /tmp/serviceflow-docker-install.sh
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin не установился. Проверьте вывод Docker и повторите установку."

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
  ROOT="$(cd -- "$(dirname -- "$SCRIPT_PATH")" && pwd)"
elif [[ -f "$PWD/docker-compose.yml" && -f "$PWD/.env.example" ]]; then
  ROOT="$PWD"
else
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    ROOT="$INSTALL_DIR"
    log "Найдена существующая копия проекта: $ROOT (код автоматически не перезаписывается)."
  elif [[ -e "$INSTALL_DIR" && -n "$(find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
    die "$INSTALL_DIR уже существует и не является копией Git. Переместите каталог или задайте SERVICEFLOW_INSTALL_DIR."
  else
    mkdir -p "$(dirname "$INSTALL_DIR")"
    log "Загружаю ServiceFlow из GitHub в $INSTALL_DIR"
    git clone --depth 1 --branch "$REPO_BRANCH" --single-branch "$REPO_URL" "$INSTALL_DIR"
    ROOT="$INSTALL_DIR"
  fi
fi

cd "$ROOT"
[[ -f docker-compose.yml && -f .env.example ]] || die "В $ROOT не найдены файлы docker-compose.yml и .env.example."
created_env=0
if [[ ! -f .env ]]; then
  cp .env.example .env
  created_env=1
  log "Создан .env из шаблона."
fi

# Fresh installs are reachable by IP by default. Existing .env is never silently changed.
if [[ "$created_env" -eq 1 ]]; then
  requested_bind="${SERVICEFLOW_BIND_ADDRESS:-0.0.0.0}"
  case "$requested_bind" in
    127.0.0.1|0.0.0.0) ;;
    *) die "SERVICEFLOW_BIND_ADDRESS должен быть 127.0.0.1 или 0.0.0.0." ;;
  esac
  tmp_env="$(mktemp "$PWD/.env.XXXXXX")"
  awk -v value="$requested_bind" '
    BEGIN { prefix="BIND_ADDRESS="; found=0 }
    index($0,prefix)==1 { print prefix value; found=1; next }
    { print }
    END { if (!found) print prefix value }
  ' .env > "$tmp_env"
  chmod 600 "$tmp_env"
  mv -f -- "$tmp_env" .env
  log "Внешний доступ: BIND_ADDRESS=$requested_bind."
fi

ensure_secret() {
  local key="$1"
  local minimum_length="$2"
  local random_bytes="$3"
  local current generated tmp_env
  current="$(sed -n "s/^${key}=//p" .env | tail -n 1)"
  if [[ -z "$current" || ${#current} -lt "$minimum_length" || "$current" == replace-with-* ]]; then
    generated="$(openssl rand -hex "$random_bytes")"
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
    log "Сгенерирован секрет: $key."
  fi
}

ensure_secret POSTGRES_PASSWORD 32 32
ensure_secret JWT_SECRET 32 48
ensure_secret SETUP_TOKEN 24 24
chmod 600 .env

bind_address="$(sed -n 's/^BIND_ADDRESS=//p' .env | tail -n 1)"
if [[ "$bind_address" == "0.0.0.0" || "$bind_address" == "::" ]]; then
  echo "ВНИМАНИЕ: в существующем .env задан BIND_ADDRESS=$bind_address."
  echo "Для production за HTTPS reverse proxy рекомендуется BIND_ADDRESS=127.0.0.1."
  echo "Существующее значение не изменено автоматически, чтобы не менять вашу сетевую конфигурацию без согласия."
fi

log "Проверяю конфигурацию Docker Compose."
docker compose -f docker-compose.yml config --quiet
log "Собираю и запускаю ServiceFlow."
docker compose -f docker-compose.yml up -d --build

web_port="$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)"
web_port="${web_port:-8080}"
printf '\n'
log "Установка завершена."
echo "Каталог: $ROOT"
bind_address="$(sed -n 's/^BIND_ADDRESS=//p' .env | tail -n 1)"
if [[ "$bind_address" == "0.0.0.0" ]]; then
  echo "Адрес в локальной сети и интернете: http://<IP-АДРЕС-СЕРВЕРА>:$web_port"
  echo "Для доступа извне разрешите TCP-порт $web_port в firewall VDS/провайдера."
  echo "ВНИМАНИЕ: HTTP не шифрует логин, пароль и данные. Для постоянной эксплуатации настройте HTTPS."
else
  echo "Локальный адрес: http://127.0.0.1:$web_port (доступен только на сервере)."
fi
setup_token="$(sed -n 's/^SETUP_TOKEN=//p' .env | tail -n 1)"
echo "Код первоначальной настройки: ${setup_token}"
echo "Введите этот код на странице первого запуска. После создания администратора он больше не понадобится."
echo "Состояние контейнеров: cd '$ROOT' && docker compose -f docker-compose.yml ps"
echo "Логи API: cd '$ROOT' && docker compose -f docker-compose.yml logs --tail=30 api"
echo "Для публичного доступа настройте HTTPS reverse proxy (например, Caddy) и firewall по docs/production-deployment.md."
echo "Не публикуйте порт 8080 в интернет и не открывайте PostgreSQL/API наружу."
