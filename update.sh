#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

log() { printf '\n[ServiceFlow] %s\n' "$*"; }
die() { printf '\n[ServiceFlow] ОШИБКА: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker не найден."
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin не найден."
command -v git >/dev/null 2>&1 || die "Git не найден."
command -v curl >/dev/null 2>&1 || die "curl не найден."
[[ -d .git && -f docker-compose.yml && -f .env ]] || die "Запустите обновление из установленного каталога ServiceFlow с .git, docker-compose.yml и .env."
[[ -f scripts/backup.sh ]] || die "Не найден scripts/backup.sh."

if [[ -n "$(git status --porcelain)" ]]; then
  die "В рабочем каталоге есть локальные изменения или неотслеживаемые файлы. Сначала сохраните их отдельно; обновление ничего не перезапишет."
fi

REMOTE_URL="$(git remote get-url origin)"
REPO_PATH="${REMOTE_URL#https://github.com/}"
REPO_PATH="${REPO_PATH#git@github.com:}"
REPO_PATH="${REPO_PATH%.git}"
RELEASE_API_BASE="${SERVICEFLOW_RELEASE_API_BASE:-https://api.github.com/repos/${REPO_PATH}/releases}"
TARGET_TAG="${SERVICEFLOW_VERSION:-}"

if [[ -z "$TARGET_TAG" ]]; then
  log "Получаю последний стабильный релиз."
  RELEASE_API_URL="${SERVICEFLOW_RELEASE_API_URL:-$RELEASE_API_BASE/latest}"
  RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$RELEASE_API_URL")" || die "Не удалось получить последний релиз GitHub."
  TARGET_TAG="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
else
  log "Проверяю опубликованный релиз $TARGET_TAG."
  RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$RELEASE_API_BASE/tags/$TARGET_TAG")" || die "Тег $TARGET_TAG не является опубликованным GitHub Release."
  RELEASE_API_TAG="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  [[ "$RELEASE_API_TAG" == "$TARGET_TAG" ]] || die "GitHub Release не подтвердил тег $TARGET_TAG."
  if printf '%s' "$RELEASE_JSON" | grep -Eq '"draft"[[:space:]]*:[[:space:]]*true'; then
    die "Черновые GitHub Releases нельзя устанавливать."
  fi
fi
[[ "$TARGET_TAG" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.-]+)?$ ]] || die "Не найден корректный тег релиза. Укажите SERVICEFLOW_VERSION=vX.Y.Z."

OLD_SHA="$(git rev-parse HEAD)"
log "Проверяю релиз $TARGET_TAG."
git fetch --depth 1 origin "refs/tags/$TARGET_TAG:refs/tags/$TARGET_TAG" || die "Тег $TARGET_TAG не найден в origin."
TARGET_SHA="$(git rev-parse "$TARGET_TAG^{commit}")"
[[ -n "$TARGET_SHA" ]] || die "Не удалось определить commit релиза."
if [[ "$TARGET_SHA" == "$OLD_SHA" ]]; then
  log "Уже установлена версия $TARGET_TAG. Обновление не требуется."
  exit 0
fi

BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
BACKUP_LOG="$(mktemp)"
log "Перед обновлением создаю и проверяю резервную копию данных."
if ! BACKUP_ROOT="$BACKUP_ROOT" bash scripts/backup.sh | tee "$BACKUP_LOG"; then
  rm -f "$BACKUP_LOG"
  die "Резервная копия не создана. Обновление отменено."
fi
BACKUP_PATH="$(sed -n 's/^Резервная копия создана и проверена: //p' "$BACKUP_LOG" | tail -n 1)"
rm -f "$BACKUP_LOG"
[[ -n "$BACKUP_PATH" && -d "$BACKUP_PATH" ]] || die "Не удалось определить путь проверенной резервной копии. Обновление отменено."

DEMO_MODE="${SERVICEFLOW_DEMO:-$(sed -n 's/^SERVICEFLOW_DEMO=//p' .env | tail -n 1)}"
DEMO_MODE="${DEMO_MODE:-0}"
[[ "$DEMO_MODE" == "0" || "$DEMO_MODE" == "1" ]] || die "SERVICEFLOW_DEMO должен быть равен 0 или 1."
COMPOSE_ARGS=(-f docker-compose.yml)
if [[ "$DEMO_MODE" == "1" ]]; then
  [[ -f docker-compose.demo.yml ]] || die "Для демонстрационного режима отсутствует docker-compose.demo.yml."
  COMPOSE_ARGS+=(-f docker-compose.demo.yml)
  log "Обновление выполняется с демонстрационным override."
fi

READY_ATTEMPTS="${SERVICEFLOW_READY_ATTEMPTS:-30}"
READY_DELAY="${SERVICEFLOW_READY_DELAY:-2}"
[[ "$READY_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || die "SERVICEFLOW_READY_ATTEMPTS должен быть положительным целым числом."
[[ "$READY_DELAY" =~ ^[0-9]+([.][0-9]+)?$ ]] || die "SERVICEFLOW_READY_DELAY должен быть неотрицательным числом."

wait_ready() {
  local attempt web_port bind_address web_host
  web_port="$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)"
  web_port="${web_port:-8080}"
  bind_address="$(sed -n 's/^BIND_ADDRESS=//p' .env | tail -n 1)"
  if [[ -z "$bind_address" || "$bind_address" == "0.0.0.0" || "$bind_address" == "::" ]]; then
    web_host="127.0.0.1"
  else
    web_host="$bind_address"
  fi
  for ((attempt=1; attempt<=READY_ATTEMPTS; attempt++)); do
    if docker compose "${COMPOSE_ARGS[@]}" exec -T api node -e 'fetch("http://127.0.0.1:3000/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1 \
      && curl -fsS "http://$web_host:$web_port/" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$READY_DELAY"
  done
  return 1
}

rollback_code() {
  local reason="$1"
  log "$reason Возвращаю предыдущую версию приложения."
  git checkout --detach "$OLD_SHA" || die "Не удалось вернуть предыдущий commit. Резервная копия данных: $BACKUP_PATH"
  docker compose "${COMPOSE_ARGS[@]}" up -d --build || die "Не удалось запустить предыдущую версию. Резервная копия данных: $BACKUP_PATH"
  if wait_ready; then
    log "Предыдущая версия приложения снова отвечает. База данных не откатывалась."
  else
    echo "Предыдущая версия не прошла readiness-проверку. Нужна ручная проверка; резервная копия: $BACKUP_PATH" >&2
  fi
  echo "База данных и документы не восстанавливались автоматически. Если миграция несовместима, сначала оцените ситуацию и только затем используйте scripts/restore.sh." >&2
  exit 1
}

log "Переключаю код на $TARGET_TAG."
git checkout --detach "$TARGET_TAG" || rollback_code "Не удалось переключить код."
docker compose "${COMPOSE_ARGS[@]}" config --quiet || rollback_code "Конфигурация релиза некорректна."
docker compose "${COMPOSE_ARGS[@]}" up -d --build || rollback_code "Сборка или запуск релиза завершились ошибкой."
if ! wait_ready; then
  rollback_code "Новая версия не прошла readiness-проверку за 60 секунд."
fi

log "Обновление до $TARGET_TAG завершено."
echo "Установленный commit: $TARGET_SHA"
echo "Проверенная резервная копия: $BACKUP_PATH"
echo "База данных и документы сохранены. Для полного отката данных используйте резервную копию только после отдельной проверки."
