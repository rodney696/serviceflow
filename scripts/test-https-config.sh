#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

bash "$ROOT/scripts/configure-https.sh" "1.2.3.4" "" "$TMP/ip.Caddyfile"
grep -q 'profile shortlived' "$TMP/ip.Caddyfile"
grep -q '^  default_sni 1.2.3.4

bash "$ROOT/scripts/configure-https.sh" "service.example.com" "ops@example.com" "$TMP/domain.Caddyfile"
grep -q 'email ops@example.com' "$TMP/domain.Caddyfile"
if grep -q 'default_sni' "$TMP/domain.Caddyfile"; then
  echo "DNS certificates must not configure an IP default SNI." >&2
  exit 1
fi
if grep -q 'profile shortlived' "$TMP/domain.Caddyfile"; then
  echo "DNS certificates must use the CA default profile, not the six-day IP profile." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "https://service.example.com/path" "" "$TMP/invalid.Caddyfile" >/dev/null 2>&1; then
  echo "A URL must not be accepted as a hostname." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "256.1.1.1" "" "$TMP/invalid-ip.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid IPv4 address must not be accepted." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "192.168.1.10" "" "$TMP/private-ip.Caddyfile" >/dev/null 2>&1; then
  echo "A private IPv4 address must not be accepted for a public certificate." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "service.example.com" "not-an-email" "$TMP/invalid-email.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid ACME email must not be accepted." >&2
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$TMP/ip.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
  docker run --rm -v "$TMP/ip-email.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
  docker run --rm -v "$TMP/domain.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
fi

echo "HTTPS configuration tests passed: IP default SNI and short-lived profile, DNS default profile, Caddy validation and input validation."
 "$TMP/ip.Caddyfile"
grep -q '^https://1.2.3.4 {

bash "$ROOT/scripts/configure-https.sh" "service.example.com" "ops@example.com" "$TMP/domain.Caddyfile"
grep -q 'email ops@example.com' "$TMP/domain.Caddyfile"
if grep -q 'profile shortlived' "$TMP/domain.Caddyfile"; then
  echo "DNS certificates must use the CA default profile, not the six-day IP profile." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "https://service.example.com/path" "" "$TMP/invalid.Caddyfile" >/dev/null 2>&1; then
  echo "A URL must not be accepted as a hostname." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "256.1.1.1" "" "$TMP/invalid-ip.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid IPv4 address must not be accepted." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "192.168.1.10" "" "$TMP/private-ip.Caddyfile" >/dev/null 2>&1; then
  echo "A private IPv4 address must not be accepted for a public certificate." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "service.example.com" "not-an-email" "$TMP/invalid-email.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid ACME email must not be accepted." >&2
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$TMP/ip.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
  docker run --rm -v "$TMP/domain.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
fi

echo "HTTPS configuration tests passed: IP short-lived profile, DNS default profile, Caddy validation and input validation."
 "$TMP/ip.Caddyfile"
grep -q 'reverse_proxy web:8080' "$TMP/ip.Caddyfile"

bash "$ROOT/scripts/configure-https.sh" "1.2.3.4" "ops@example.com" "$TMP/ip-email.Caddyfile"
grep -q 'email ops@example.com' "$TMP/ip-email.Caddyfile"
grep -q '^  default_sni 1.2.3.4

bash "$ROOT/scripts/configure-https.sh" "service.example.com" "ops@example.com" "$TMP/domain.Caddyfile"
grep -q 'email ops@example.com' "$TMP/domain.Caddyfile"
if grep -q 'profile shortlived' "$TMP/domain.Caddyfile"; then
  echo "DNS certificates must use the CA default profile, not the six-day IP profile." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "https://service.example.com/path" "" "$TMP/invalid.Caddyfile" >/dev/null 2>&1; then
  echo "A URL must not be accepted as a hostname." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "256.1.1.1" "" "$TMP/invalid-ip.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid IPv4 address must not be accepted." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "192.168.1.10" "" "$TMP/private-ip.Caddyfile" >/dev/null 2>&1; then
  echo "A private IPv4 address must not be accepted for a public certificate." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "service.example.com" "not-an-email" "$TMP/invalid-email.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid ACME email must not be accepted." >&2
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$TMP/ip.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
  docker run --rm -v "$TMP/domain.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
fi

echo "HTTPS configuration tests passed: IP short-lived profile, DNS default profile, Caddy validation and input validation."
 "$TMP/ip-email.Caddyfile"

bash "$ROOT/scripts/configure-https.sh" "service.example.com" "ops@example.com" "$TMP/domain.Caddyfile"
grep -q 'email ops@example.com' "$TMP/domain.Caddyfile"
if grep -q 'profile shortlived' "$TMP/domain.Caddyfile"; then
  echo "DNS certificates must use the CA default profile, not the six-day IP profile." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "https://service.example.com/path" "" "$TMP/invalid.Caddyfile" >/dev/null 2>&1; then
  echo "A URL must not be accepted as a hostname." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "256.1.1.1" "" "$TMP/invalid-ip.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid IPv4 address must not be accepted." >&2
  exit 1
fi

if bash "$ROOT/scripts/configure-https.sh" "192.168.1.10" "" "$TMP/private-ip.Caddyfile" >/dev/null 2>&1; then
  echo "A private IPv4 address must not be accepted for a public certificate." >&2
  exit 1
fi
if bash "$ROOT/scripts/configure-https.sh" "service.example.com" "not-an-email" "$TMP/invalid-email.Caddyfile" >/dev/null 2>&1; then
  echo "An invalid ACME email must not be accepted." >&2
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$TMP/ip.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
  docker run --rm -v "$TMP/domain.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile
fi

echo "HTTPS configuration tests passed: IP short-lived profile, DNS default profile, Caddy validation and input validation."
