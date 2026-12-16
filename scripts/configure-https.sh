#!/usr/bin/env bash
set -Eeuo pipefail

host="${1:-}"
email="${2:-}"
output="${3:-Caddyfile}"

[[ -n "$host" ]] || { echo "A public IPv4 address or DNS hostname is required." >&2; exit 2; }
[[ "$host" != *$'\n'* && "$host" != *$'\r'* ]] || { echo "Invalid host." >&2; exit 2; }

is_ipv4=0
if [[ "$host" =~ ^[0-9.]+$ ]]; then
  IFS='.' read -r -a octets <<< "$host"
  [[ ${#octets[@]} -eq 4 ]] || { echo "Invalid IPv4 address." >&2; exit 2; }
  for octet in "${octets[@]}"; do
    [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] && ((10#$octet <= 255)) || { echo "Invalid IPv4 address." >&2; exit 2; }
  done
  is_ipv4=1
else
  [[ "$host" =~ ^[A-Za-z0-9.-]+$ && "$host" != .* && "$host" != *. && "$host" != *..* ]] || {
    echo "Use a DNS hostname without scheme, path or port." >&2
    exit 2
  }
  IFS='.' read -r -a labels <<< "$host"
  for label in "${labels[@]}"; do
    [[ "$label" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || {
      echo "Invalid DNS hostname." >&2
      exit 2
    }
  done
  [[ ${#labels[@]} -ge 2 ]] || { echo "A fully qualified DNS hostname is required." >&2; exit 2; }
fi

if [[ -n "$email" ]]; then
  [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || {
    echo "Invalid ACME contact email." >&2
    exit 2
  }
fi

tmp="$(mktemp "${output}.XXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
{
  if [[ -n "$email" ]]; then
    printf "{\n  email %s\n}\n\n" "$email"
  fi
  printf "%s {\n  encode zstd gzip\n" "$host"
  if [[ "$is_ipv4" -eq 1 ]]; then
    cat <<'TLS'
  tls {
    issuer acme {
      profile shortlived
    }
  }
TLS
  fi
  cat <<'PROXY'
  reverse_proxy web:8080
}
PROXY
} > "$tmp"
chmod 644 "$tmp"
mv -f -- "$tmp" "$output"
trap - EXIT
