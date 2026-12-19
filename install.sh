#!/usr/bin/env bash
set -Eeuo pipefail

REPO_URL="${SERVICEFLOW_REPO_URL:-https://github.com/rodney696/serviceflow.git}"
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
    REPO_PATH="${REPO_URL#https://github.com/}"
    REPO_PATH="${REPO_PATH#git@github.com:}"
    REPO_PATH="${REPO_PATH%.git}"
    RELEASE_API_BASE="${SERVICEFLOW_RELEASE_API_BASE:-https://api.github.com/repos/${REPO_PATH}/releases}"
    RELEASE_TAG="${SERVICEFLOW_VERSION:-}"
    if [[ -z "$RELEASE_TAG" ]]; then
      log "Получаю последнюю стабильную версию ServiceFlow."
      RELEASE_API_URL="${SERVICEFLOW_RELEASE_API_URL:-$RELEASE_API_BASE/latest}"
      RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$RELEASE_API_URL")" || die "Не удалось получить последний релиз. Можно указать SERVICEFLOW_VERSION=vX.Y.Z."
      RELEASE_TAG="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    else
      log "Проверяю опубликованный релиз $RELEASE_TAG."
      RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$RELEASE_API_BASE/tags/$RELEASE_TAG")" || die "Тег $RELEASE_TAG не является опубликованным GitHub Release."
      RELEASE_API_TAG="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
      [[ "$RELEASE_API_TAG" == "$RELEASE_TAG" ]] || die "GitHub Release не подтвердил тег $RELEASE_TAG."
      if printf '%s' "$RELEASE_JSON" | grep -Eq '"draft"[[:space:]]*:[[:space:]]*true'; then
        die "Черновые GitHub Releases нельзя устанавливать."
      fi
    fi
    [[ "$RELEASE_TAG" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.-]+)?$ ]] || die "Не найден корректный тег стабильного релиза. Укажите SERVICEFLOW_VERSION=vX.Y.Z."
    mkdir -p "$(dirname "$INSTALL_DIR")"
    log "Загружаю ServiceFlow $RELEASE_TAG из GitHub в $INSTALL_DIR"
    git clone --depth 1 --branch "$RELEASE_TAG" "$REPO_URL" "$INSTALL_DIR"
    ROOT="$INSTALL_DIR"
  fi
fi

cd "$ROOT"
[[ -f docker-compose.yml && -f .env.example ]] || die "В $ROOT не найдены файлы docker-compose.yml и .env.example."
if [[ ! -f .env ]]; then
  cp .env.example .env
  log "Создан .env из шаблона."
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

DEMO_MODE="${SERVICEFLOW_DEMO:-$(sed -n 's/^SERVICEFLOW_DEMO=//p' .env | tail -n 1)}"
DEMO_MODE="${DEMO_MODE:-0}"
[[ "$DEMO_MODE" == "0" || "$DEMO_MODE" == "1" ]] || die "SERVICEFLOW_DEMO должен быть равен 0 или 1."
COMPOSE_ARGS=(-f docker-compose.yml)
if [[ "$DEMO_MODE" == "1" ]]; then
  [[ -f docker-compose.demo.yml ]] || die "Для демонстрационного режима отсутствует docker-compose.demo.yml."
  COMPOSE_ARGS+=(-f docker-compose.demo.yml)
  log "Включён демонстрационный режим. Не используйте его для публичной эксплуатации."
fi
printf -v COMPOSE_DISPLAY 'docker compose %q ' "${COMPOSE_ARGS[@]}"

log "Проверяю конфигурацию Docker Compose."
docker compose "${COMPOSE_ARGS[@]}" config --quiet
log "Собираю и запускаю ServiceFlow."
docker compose "${COMPOSE_ARGS[@]}" up -d --build

web_port="$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)"
web_port="${web_port:-8080}"
printf '\n'
log "Установка завершена."
echo "Каталог: $ROOT"
echo "Адрес: http://IP_ВАШЕГО_СЕРВЕРА:${web_port}"
echo "Состояние контейнеров: cd '$ROOT' && ${COMPOSE_DISPLAY}ps"
echo "Логи API: cd '$ROOT' && ${COMPOSE_DISPLAY}logs --tail=30 api"
echo "Важно: для публичного доступа настройте HTTPS и firewall. Не открывайте PostgreSQL/API наружу."
