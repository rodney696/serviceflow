#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/fakebin" "$TMP/fresh" "$TMP/template" "$TMP/custom" "$TMP/demo"
cat > "$TMP/fakebin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >> "\${MOCK_DOCKER_LOG:-/dev/null}"
if [[ "$1" == "compose" ]]; then
  case " $* " in
    *" version "*) exit 0 ;;
    *" config --quiet "*) exit 0 ;;
    *" up "*) exit 0 ;;
  esac
fi
echo "Unexpected docker command: $*" >&2
exit 1
MOCK
chmod +x "$TMP/fakebin/docker"
cat > "$TMP/fakebin/sed" <<'MOCK'
#!/usr/bin/env bash
for arg in "$@"; do
  if [[ "$arg" == -i* ]]; then
    echo "Installer must not rely on sed -i" >&2
    exit 99
  fi
done
exec /usr/bin/sed "$@"
MOCK
chmod +x "$TMP/fakebin/sed"

copy_installer() {
  local target="$1"
  cp "$ROOT/install.sh" "$target/install.sh"
  cp "$ROOT/.env.example" "$target/.env.example"
  cp "$ROOT/docker-compose.yml" "$target/docker-compose.yml"
  cp "$ROOT/docker-compose.demo.yml" "$target/docker-compose.demo.yml"
}

run_installer() {
  local target="$1"
  shift
  : > "$TMP/docker.log"
  (cd "$target" && env MOCK_DOCKER_LOG="$TMP/docker.log" PATH="$TMP/fakebin:$PATH" "$@" bash ./install.sh >/dev/null)
}

assert_secret() {
  local file="$1" key="$2" minimum="$3" value
  value="$(sed -n "s/^${key}=//p" "$file" | tail -n 1)"
  [[ -n "$value" && ${#value} -ge "$minimum" && "$value" != replace-with-* ]] || {
    echo "Invalid generated secret: $key" >&2
    exit 1
  }
}

copy_installer "$TMP/fresh"
run_installer "$TMP/fresh"
grep -Fq "compose -f docker-compose.yml config --quiet" "$TMP/docker.log"
! grep -Fq "docker-compose.demo.yml" "$TMP/docker.log"
[[ "$(stat -c '%a' "$TMP/fresh/.env")" == "600" ]]
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32"; do
  assert_secret "$TMP/fresh/.env" "${pair%%:*}" "${pair##*:}"
done
cp "$TMP/fresh/.env" "$TMP/fresh-before.env"
run_installer "$TMP/fresh"
cmp "$TMP/fresh-before.env" "$TMP/fresh/.env"

copy_installer "$TMP/template"
cp "$TMP/template/.env.example" "$TMP/template/.env"
run_installer "$TMP/template"
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32" "SETUP_TOKEN:24"; do
  assert_secret "$TMP/template/.env" "${pair%%:*}" "${pair##*:}"
done

copy_installer "$TMP/demo"
run_installer "$TMP/demo" SERVICEFLOW_DEMO=1
grep -Fq "compose -f docker-compose.yml -f docker-compose.demo.yml config --quiet" "$TMP/docker.log"

copy_installer "$TMP/custom"
cat > "$TMP/custom/.env" <<'CUSTOM'
POSTGRES_DB=serviceflow
POSTGRES_USER=serviceflow
POSTGRES_PASSWORD=my-custom-database-password-123456
JWT_SECRET=my-custom-jwt-secret-that-is-long-enough-123456
CUSTOM
cp "$TMP/custom/.env" "$TMP/custom-before.env"
run_installer "$TMP/custom"
grep -v '^SETUP_TOKEN=' "$TMP/custom/.env" > "$TMP/custom-after-preserved.env"
cmp "$TMP/custom-before.env" "$TMP/custom-after-preserved.env"
assert_secret "$TMP/custom/.env" "SETUP_TOKEN" 24
[[ "$(stat -c '%a' "$TMP/custom/.env")" == "600" ]]

echo "Installer tests passed: generate missing/placeholder secrets, preserve custom values, and enforce .env permissions."
