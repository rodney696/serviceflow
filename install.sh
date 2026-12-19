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
if ! command -v age >/dev/null 2>&1; then
  log "age не установлен. Шифрование резервных копий будет доступно после установки age и настройки BACKUP_AGE_RECIPIENT."
fi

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
[[ -f scripts/configure-https.sh ]] || die "Не найден генератор HTTPS-конфигурации scripts/configure-https.sh."
created_env=0
if [[ ! -f .env ]]; then
  cp .env.example .env
  created_env=1
  log "Создан .env из шаблона."
fi

ensure_secret() {
  local key="$1"
  local minimum_length="$2"
  local random_bytes="$3"
  local current generated tmp_env
  current="$(sed -n "s/^${key}=//p" .env | tail -n 1)"
  if [[ -z "$current" || ${#current} -lt "$minimum_length" || "$current" == replace-with-* || "$current" == change_me* || "$current" == change-me* || "$current" == your_secret_here* || "$current" == your-secret-here* ]]; then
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

set_env_value() {
  local key="$1" value="$2" tmp_env
  tmp_env="$(mktemp "${ROOT}/.env.XXXXXX")"
  awk -v key="$key" -v value="$value" '
    BEGIN { prefix=key "="; found=0 }
    index($0,prefix)==1 { print prefix value; found=1; next }
    { print }
    END { if (!found) print prefix value }
  ' .env > "$tmp_env"
  chmod 600 "$tmp_env"
  mv -f -- "$tmp_env" .env
}

configured_host="$(sed -n 's/^SERVICEFLOW_HOST=//p' .env | tail -n 1)"
requested_host="${SERVICEFLOW_HOST:-$configured_host}"
if [[ -z "$requested_host" && -r /dev/tty ]]; then
  printf '\n[ServiceFlow] Если используется домен, заранее направьте его DNS-запись A на этот сервер.\n'
  read -r -p "Домен (например, service.example.com) или Enter для HTTPS по IP: " requested_host </dev/tty || true
fi
if [[ -z "$requested_host" ]]; then
  log "Определяю публичный IPv4-адрес сервера для HTTPS."
  requested_host="$(curl -4fsS --max-time 10 https://api.ipify.org 2>/dev/null || true)"
fi
[[ -n "$requested_host" ]] || die "Не удалось определить публичный IPv4. Повторите запуск с SERVICEFLOW_HOST=ваш-домен-или-IP."
acme_email="${SERVICEFLOW_ACME_EMAIL:-$(sed -n 's/^ACME_EMAIL=//p' .env | tail -n 1)}"
generated_caddyfile="$(mktemp "${ROOT}/.Caddyfile.generated.XXXXXX")"
trap 'rm -f -- "$generated_caddyfile"' EXIT
log "Проверяю адрес и готовлю конфигурацию HTTPS для $requested_host."
bash scripts/configure-https.sh "$requested_host" "$acme_email" "$generated_caddyfile"

set_env_value SERVICEFLOW_HOST "$requested_host"
set_env_value ACME_EMAIL "$acme_email"
chmod 600 .env

if [[ ! -f Caddyfile ]]; then
  mv -f -- "$generated_caddyfile" "$ROOT/Caddyfile"
else
  log "Найден собственный Caddyfile; сохраняю его без изменений."
fi
rm -f -- "$generated_caddyfile"
trap - EXIT

log "Проверяю конфигурацию Docker Compose."
docker compose -f docker-compose.yml config --quiet
log "Проверяю синтаксис конфигурации Caddy."
docker compose -f docker-compose.yml run --rm --no-deps --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile
log "Собираю и запускаю ServiceFlow."
docker compose -f docker-compose.yml up -d --build

https_wait_seconds="${SERVICEFLOW_HTTPS_WAIT_SECONDS:-120}"
[[ "$https_wait_seconds" =~ ^[0-9]+$ ]] || die "SERVICEFLOW_HTTPS_WAIT_SECONDS должен быть целым числом."
https_ready=0
if (( https_wait_seconds > 0 )); then
  log "Проверяю доступность ServiceFlow по HTTPS (до ${https_wait_seconds} секунд)."
  https_deadline=$((SECONDS + https_wait_seconds))
  while (( SECONDS < https_deadline )); do
    if curl --silent --show-error --fail --connect-timeout 3 --max-time 5 "https://$requested_host/api/setup/status" >/dev/null 2>&1; then
      https_ready=1
      break
    fi
    sleep 3
  done
fi

if [[ "${SERVICEFLOW_SKIP_BACKUP_SETUP:-0}" != "1" ]]; then
  log "Настраиваю ежедневное резервное копирование и очистку старых копий."
  bash scripts/install-backup-schedule.sh
  log "Создаю первую проверенную резервную копию базы и документов."
  bash scripts/backup.sh
  bash scripts/prune-backups.sh --apply
  bash scripts/maintenance-cleanup.sh --apply
else
  log "Настройка резервного копирования пропущена тестовым режимом."
fi

printf '\n'
log "Установка завершена."
echo "Каталог: $ROOT"
echo "Защищённый адрес ServiceFlow: https://$requested_host"
if [[ "$https_ready" == "1" ]]; then
  echo "HTTPS проверен: сертификат доверенный, приложение отвечает."
else
  echo "ВНИМАНИЕ: HTTPS пока не подтвердился. Проверьте DNS и доступность TCP 80/443; Caddy продолжит автоматические попытки."
  docker compose -f docker-compose.yml logs --tail=40 caddy || true
fi
echo "Для доступа извне разрешите TCP-порты 80 и 443 в firewall VDS/провайдера."
if [[ "$requested_host" =~ ^[0-9.]+$ ]]; then
  echo "Для IP используется короткоживущий сертификат Let's Encrypt (160 часов); Caddy автоматически обновляет его."
else
  echo "Caddy автоматически получает и продлевает сертификат для домена. Убедитесь, что DNS A/AAAA указывает на этот сервер."
fi
setup_token="$(sed -n 's/^SETUP_TOKEN=//p' .env | tail -n 1)"
echo "Код первоначальной настройки: ${setup_token}"
echo "Введите этот код на странице первого запуска. После создания администратора он больше не понадобится."
echo "Состояние контейнеров: cd '$ROOT' && docker compose -f docker-compose.yml ps"
echo "Логи API: cd '$ROOT' && docker compose -f docker-compose.yml logs --tail=30 api"
echo "HTTPS обслуживается встроенным Caddy; сертификаты хранятся в постоянных Docker volumes."
echo "Не публикуйте API (3000/tcp) и PostgreSQL (5432/tcp) наружу."
