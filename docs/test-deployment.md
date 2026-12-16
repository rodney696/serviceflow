# Изолированная тестовая установка ServiceFlow

Этот порядок предназначен для ручной проверки кандидатной ветки на компьютере, iPhone и Android. Он не обновляет существующую установку и не использует её базу данных или загруженные файлы.

## Принципы изоляции

- Рабочий каталог: `/opt/serviceflow` — не изменять.
- Тестовый каталог: `/opt/serviceflow-test`.
- Тестовый Compose project: `serviceflow-test`. Это создаёт отдельные контейнеры, сеть и именованные тома.
- Тестовый web-порт: `127.0.0.1:18080`.
- PostgreSQL и API остаются только во внутренней Docker-сети.
- Не использовать `docker compose down -v`: эта команда удалит тома тестовой базы и загрузок.
- Не выполнять `git pull`, `checkout` или установщик в рабочем каталоге.
- Не подключать тестовую версию к рабочей базе или каталогу uploads.

## Предварительные проверки

До запуска убедиться, что:
1. Есть актуальная резервная копия рабочей базы и файлов, а восстановление проверено.
2. Docker Engine и Docker Compose работают.
3. Каталог `/opt/serviceflow-test` ещё не существует либо пуст. Если он уже содержит данные, остановиться и выяснить их назначение.
4. Порт 18080 свободен.
5. Для доступа с телефона подготовлен HTTPS-адрес тестовой версии через reverse proxy. Не открывать тестовый HTTP-порт в интернет.

## Получить кандидатную ветку

Команды выполняются отдельно от рабочей установки:

```bash
if sudo test -e /opt/serviceflow-test; then
  echo 'Каталог /opt/serviceflow-test уже существует — остановиться и проверить его содержимое.' >&2
  exit 1
fi
sudo git clone --branch release/visual-test-candidate --single-branch https://github.com/rodney696/serviceflow.git /opt/serviceflow-test
cd /opt/serviceflow-test
git status --short --branch
git rev-parse HEAD
```

Сверить HEAD с проверенным commit SHA, указанным в актуальном отчёте CI/PR, прежде чем запускать контейнеры. Если SHA отличается — не продолжать, сначала выяснить причину.

## Подготовить отдельные секреты

```bash
cd /opt/serviceflow-test
sudo cp .env.example .env
sudo python3 - <<'PY'
from pathlib import Path
import re
import secrets

path = Path(".env")
content = path.read_text()
values = {
    "POSTGRES_PASSWORD": secrets.token_hex(32),
    "JWT_SECRET": secrets.token_hex(48),
    "SETUP_TOKEN": secrets.token_hex(24),
    "BIND_ADDRESS": "127.0.0.1",
    "WEB_PORT": "18080",
}
for key, value in values.items():
    pattern = rf"^{re.escape(key)}=.*$"
    content, count = re.subn(pattern, f"{key}={value}", content, flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f"Ожидалась ровно одна строка {key}= в .env, найдено: {count}")
path.write_text(content)
path.chmod(0o600)
PY
```

Проверить, что значения секретов не остались шаблонными, не выводя сами секреты в терминал или чат:

```bash
sudo grep -Eq '^POSTGRES_PASSWORD=.{32,}$' .env
sudo grep -Eq '^JWT_SECRET=.{32,}$' .env
sudo grep -Eq '^SETUP_TOKEN=.{24,}$' .env
sudo grep -E '^(BIND_ADDRESS|WEB_PORT)=' .env
```

Сохранить одноразовый SETUP_TOKEN локально в защищённом месте для создания первого тестового администратора. Не отправлять его в сообщения и не публиковать в логах.

## Запуск тестового экземпляра

Проверить порт и Compose-конфигурацию:

```bash
sudo ss -ltn | grep -E '127\\.0\\.1:18080|:18080 ' && echo 'Порт занят — остановиться' || true
sudo docker compose -p serviceflow-test -f docker-compose.yml config --quiet
```

Если порт свободен, собрать и запустить отдельный экземпляр:

```bash
sudo docker compose -p serviceflow-test -f docker-compose.yml up -d --build
sudo docker compose -p serviceflow-test -f docker-compose.yml ps
```

Проверить readiness API и доступность web локально:

```bash
sudo docker compose -p serviceflow-test -f docker-compose.yml ps
curl -fsS http://127.0.0.1:18080/ >/dev/null
```

Если команда завершается ошибкой, не удалять тома и не повторять установку вслепую. Сначала изучить логи:

```bash
sudo docker compose -p serviceflow-test -f docker-compose.yml logs --tail=100 web api db
```

## Доступ с устройств

Для локальной проверки с компьютера можно использовать SSH-туннель:

```bash
ssh -L 18080:127.0.0.1:18080 USER@SERVER
```

После подключения открыть `http://127.0.0.1:18080` на компьютере.

Для проверки с iPhone и Android нужен HTTPS-адрес, направленный reverse proxy на `127.0.0.1:18080`. До настройки домена и HTTPS не открывать порт 18080 наружу и не использовать публичный HTTP-доступ. Существующую конфигурацию Caddy/Nginx не менять без предварительной проверки её содержимого и согласования.

## Остановка и удаление тестового экземпляра

Обычная остановка без удаления данных:

```bash
cd /opt/serviceflow-test
sudo docker compose -p serviceflow-test -f docker-compose.yml stop
```

Повторный запуск:

```bash
sudo docker compose -p serviceflow-test -f docker-compose.yml start
```

Удаление контейнеров и сети без удаления базы и файлов:

```bash
sudo docker compose -p serviceflow-test -f docker-compose.yml down
```

Не добавлять `-v`, если намеренно не требуется уничтожить только тестовые тома и это отдельно не подтверждено.

## Критерий готовности тестовой установки

- [ ] Проверен ожидаемый commit SHA.
- [ ] Тестовые секреты независимы от рабочей установки.
- [ ] Compose использует проект `serviceflow-test`.
- [ ] Тестовые контейнеры, сеть и тома изолированы.
- [ ] Порт 18080 доступен только на loopback.
- [ ] Web и API готовы, PostgreSQL healthy.
- [ ] HTTPS-маршрут для тестового домена настроен и проверен.
- [ ] Первый тестовый администратор создан.
- [ ] На тестовых данных проверены вход, создание заявки и базовые действия.
- [ ] Только после этого начинать ручную проверку на физических устройствах.

Этот документ описывает безопасный порядок действий. Его добавление в репозиторий не запускает установку и не изменяет существующую систему.
