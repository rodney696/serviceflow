#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/fakebin" "$TMP/fresh" "$TMP/template" "$TMP/custom"
cat > "$TMP/fakebin/docker" <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == "compose" ]]; then
  for arg in "$@"; do
    if [[ "$arg" == "docker-compose.demo.yml" ]]; then
      echo "Production installer must not use docker-compose.demo.yml" >&2
      exit 98
    fi
  done
  case " $* " in
    *" version "*) exit 0 ;;
    *" config --quiet "*) exit 0 ;;
    *" run --rm --no-deps --entrypoint caddy caddy validate "*) exit 0 ;;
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
cat > "$TMP/fakebin/curl" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
chmod +x "$TMP/fakebin/curl"

copy_installer() {
  local target="$1"
  cp "$ROOT/install.sh" "$target/install.sh"
  cp "$ROOT/.env.example" "$target/.env.example"
  cp "$ROOT/docker-compose.yml" "$target/docker-compose.yml"
  mkdir -p "$target/scripts"
  cp "$ROOT/scripts/configure-https.sh" "$target/scripts/configure-https.sh"
}

run_installer() {
  local target="$1"
  (cd "$target" && SERVICEFLOW_HOST=1.2.3.4 SERVICEFLOW_HTTPS_WAIT_SECONDS=1 PATH="$TMP/fakebin:$PATH" bash ./install.sh >/dev/null)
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
[[ "$(stat -c '%a' "$TMP/fresh/.env")" == "600" ]]
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32"; do
  assert_secret "$TMP/fresh/.env" "${pair%%:*}" "${pair##*:}"
done
grep -qx 'SERVICEFLOW_HOST=1.2.3.4' "$TMP/fresh/.env"
grep -q 'profile shortlived' "$TMP/fresh/Caddyfile" || {
  echo "Fresh IP installation must configure the short-lived ACME profile" >&2
  exit 1
}
grep -q '^  default_sni 1.2.3.4
cp "$TMP/fresh/.env" "$TMP/fresh-before.env"
run_installer "$TMP/fresh"
cmp "$TMP/fresh-before.env" "$TMP/fresh/.env"

copy_installer "$TMP/template"
cp "$TMP/template/.env.example" "$TMP/template/.env"
run_installer "$TMP/template"
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32" "SETUP_TOKEN:24"; do
  assert_secret "$TMP/template/.env" "${pair%%:*}" "${pair##*:}"
done

copy_installer "$TMP/custom"
cat > "$TMP/custom/.env" <<'CUSTOM'
POSTGRES_DB=serviceflow
POSTGRES_USER=serviceflow
POSTGRES_PASSWORD=my-custom-database-password-123456
JWT_SECRET=my-custom-jwt-secret-that-is-long-enough-123456
CUSTOM
cp "$TMP/custom/.env" "$TMP/custom-before.env"
run_installer "$TMP/custom"
grep -Ev '^(SETUP_TOKEN|SERVICEFLOW_HOST|ACME_EMAIL)=' "$TMP/custom/.env" > "$TMP/custom-after-preserved.env"
grep -qx 'SERVICEFLOW_HOST=1.2.3.4' "$TMP/custom/.env"
grep -qx 'ACME_EMAIL=' "$TMP/custom/.env"
cmp "$TMP/custom-before.env" "$TMP/custom-after-preserved.env"
assert_secret "$TMP/custom/.env" "SETUP_TOKEN" 24
[[ "$(stat -c '%a' "$TMP/custom/.env")" == "600" ]]

echo "Installer tests passed: generate secrets, configure HTTPS for a public IP, preserve existing settings, and enforce .env permissions."
 "$TMP/fresh/Caddyfile" || {
  echo "Fresh IP installation must configure default SNI for clients without SNI" >&2
  exit 1
}
grep -q '^https://1.2.3.4 {
cp "$TMP/fresh/.env" "$TMP/fresh-before.env"
run_installer "$TMP/fresh"
cmp "$TMP/fresh-before.env" "$TMP/fresh/.env"

copy_installer "$TMP/template"
cp "$TMP/template/.env.example" "$TMP/template/.env"
run_installer "$TMP/template"
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32" "SETUP_TOKEN:24"; do
  assert_secret "$TMP/template/.env" "${pair%%:*}" "${pair##*:}"
done

copy_installer "$TMP/custom"
cat > "$TMP/custom/.env" <<'CUSTOM'
POSTGRES_DB=serviceflow
POSTGRES_USER=serviceflow
POSTGRES_PASSWORD=my-custom-database-password-123456
JWT_SECRET=my-custom-jwt-secret-that-is-long-enough-123456
CUSTOM
cp "$TMP/custom/.env" "$TMP/custom-before.env"
run_installer "$TMP/custom"
grep -Ev '^(SETUP_TOKEN|SERVICEFLOW_HOST|ACME_EMAIL)=' "$TMP/custom/.env" > "$TMP/custom-after-preserved.env"
grep -qx 'SERVICEFLOW_HOST=1.2.3.4' "$TMP/custom/.env"
grep -qx 'ACME_EMAIL=' "$TMP/custom/.env"
cmp "$TMP/custom-before.env" "$TMP/custom-after-preserved.env"
assert_secret "$TMP/custom/.env" "SETUP_TOKEN" 24
[[ "$(stat -c '%a' "$TMP/custom/.env")" == "600" ]]

echo "Installer tests passed: generate secrets, configure HTTPS for a public IP, preserve existing settings, and enforce .env permissions."
 "$TMP/fresh/Caddyfile"
grep -q 'reverse_proxy web:8080' "$TMP/fresh/Caddyfile"
cp "$TMP/fresh/.env" "$TMP/fresh-before.env"
run_installer "$TMP/fresh"
cmp "$TMP/fresh-before.env" "$TMP/fresh/.env"

copy_installer "$TMP/template"
cp "$TMP/template/.env.example" "$TMP/template/.env"
run_installer "$TMP/template"
for pair in "POSTGRES_PASSWORD:32" "JWT_SECRET:32" "SETUP_TOKEN:24"; do
  assert_secret "$TMP/template/.env" "${pair%%:*}" "${pair##*:}"
done

copy_installer "$TMP/custom"
cat > "$TMP/custom/.env" <<'CUSTOM'
POSTGRES_DB=serviceflow
POSTGRES_USER=serviceflow
POSTGRES_PASSWORD=my-custom-database-password-123456
JWT_SECRET=my-custom-jwt-secret-that-is-long-enough-123456
CUSTOM
cp "$TMP/custom/.env" "$TMP/custom-before.env"
run_installer "$TMP/custom"
grep -Ev '^(SETUP_TOKEN|SERVICEFLOW_HOST|ACME_EMAIL)=' "$TMP/custom/.env" > "$TMP/custom-after-preserved.env"
grep -qx 'SERVICEFLOW_HOST=1.2.3.4' "$TMP/custom/.env"
grep -qx 'ACME_EMAIL=' "$TMP/custom/.env"
cmp "$TMP/custom-before.env" "$TMP/custom-after-preserved.env"
assert_secret "$TMP/custom/.env" "SETUP_TOKEN" 24
[[ "$(stat -c '%a' "$TMP/custom/.env")" == "600" ]]

echo "Installer tests passed: generate secrets, configure HTTPS for a public IP, preserve existing settings, and enforce .env permissions."
