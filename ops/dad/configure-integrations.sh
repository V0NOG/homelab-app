#!/usr/bin/env bash
set -Eeuo pipefail

readonly ENV_FILE="/srv/compose/media-stack/.env"
readonly REPO_DIR="/srv/compose/media-stack/homelab-app"
readonly COMPOSE_FILE="ops/dad/docker-compose.yml"
readonly NAVIDROME_URL="http://127.0.0.1:4533"
readonly AUDIOBOOKSHELF_URL="http://127.0.0.1:13378"
readonly HEALTH_URL="http://127.0.0.1:8009/health"

if [ ! -f "$ENV_FILE" ]; then
  printf 'Missing %s\n' "$ENV_FILE" >&2
  exit 1
fi

for command in curl docker md5sum openssl python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf 'Required command is missing: %s\n' "$command" >&2
    exit 1
  fi
done

tmp_dir="$(mktemp -d)"
trap 'rm -rf -- "$tmp_dir"' EXIT

printf 'Configure Dad PiMedia integrations\n'
printf 'Passwords are hidden and are not sent to GitHub or printed.\n\n'

read -r -p 'Navidrome administrator username: ' navidrome_user
read -r -s -p 'Navidrome administrator password: ' navidrome_password
printf '\n'

if [ -z "$navidrome_user" ] || [ -z "$navidrome_password" ]; then
  printf 'Navidrome username and password are required.\n' >&2
  exit 1
fi

navidrome_salt="$(openssl rand -hex 8)"
navidrome_token="$(printf '%s' "${navidrome_password}${navidrome_salt}" | md5sum | awk '{print $1}')"

if ! curl -fsS --get \
  --data-urlencode "u=${navidrome_user}" \
  --data-urlencode "t=${navidrome_token}" \
  --data-urlencode "s=${navidrome_salt}" \
  --data-urlencode 'v=1.16.1' \
  --data-urlencode 'c=pimedia' \
  --data-urlencode 'f=json' \
  "${NAVIDROME_URL}/rest/ping.view" >"${tmp_dir}/navidrome.json"; then
  printf 'Could not contact Navidrome. No configuration was changed.\n' >&2
  exit 1
fi

if ! python3 -c 'import json,sys; data=json.load(open(sys.argv[1])); raise SystemExit(0 if data.get("subsonic-response", {}).get("status") == "ok" else 1)' "${tmp_dir}/navidrome.json"; then
  printf 'Navidrome rejected those credentials. No configuration was changed.\n' >&2
  exit 1
fi

unset navidrome_salt navidrome_token
printf 'Navidrome credentials verified.\n\n'

read -r -p 'Audiobookshelf administrator username: ' audiobookshelf_user
read -r -s -p 'Audiobookshelf administrator password: ' audiobookshelf_password
printf '\n'

if [ -z "$audiobookshelf_user" ] || [ -z "$audiobookshelf_password" ]; then
  printf 'Audiobookshelf username and password are required.\n' >&2
  exit 1
fi

if ! printf '%s' "$audiobookshelf_password" \
  | python3 -c 'import json,sys; print(json.dumps({"username": sys.argv[1], "password": sys.stdin.read()}))' "$audiobookshelf_user" \
  | curl -fsS -H 'Content-Type: application/json' --data-binary @- \
      "${AUDIOBOOKSHELF_URL}/login" >"${tmp_dir}/audiobookshelf-login.json"; then
  printf 'Audiobookshelf rejected those credentials. No configuration was changed.\n' >&2
  exit 1
fi

audiobookshelf_token="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("user", {}).get("token", ""))' "${tmp_dir}/audiobookshelf-login.json")"
if [ -z "$audiobookshelf_token" ]; then
  printf 'Audiobookshelf login succeeded but returned no API token. No configuration was changed.\n' >&2
  exit 1
fi

printf 'Authorization: Bearer %s\n' "$audiobookshelf_token" >"${tmp_dir}/audiobookshelf-header"
chmod 600 "${tmp_dir}/audiobookshelf-header"
curl -fsS -H @"${tmp_dir}/audiobookshelf-header" \
  "${AUDIOBOOKSHELF_URL}/api/libraries" >"${tmp_dir}/audiobookshelf-libraries.json"

audiobookshelf_library_id="$(python3 -c '
import json, sys
libraries = json.load(open(sys.argv[1])).get("libraries", [])
for library in libraries:
    folders = library.get("folders", [])
    if any(folder.get("fullPath") == "/audiobooks" for folder in folders):
        print(library.get("id", ""))
        break
' "${tmp_dir}/audiobookshelf-libraries.json")"

if [ -z "$audiobookshelf_library_id" ]; then
  printf 'No Audiobookshelf library using /audiobooks was found. No configuration was changed.\n' >&2
  exit 1
fi

unset audiobookshelf_password
printf 'Audiobookshelf credentials and Audiobooks library verified.\n'

quote_env_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\'/\\\'}"
  printf "'%s'" "$value"
}

set_env_value() {
  local key="$1"
  local value="$2"
  local output="${tmp_dir}/env-${key}"
  local found=0
  local line

  : >"$output"
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" == "${key}="* ]]; then
      printf '%s=%s\n' "$key" "$(quote_env_value "$value")" >>"$output"
      found=1
    else
      printf '%s\n' "$line" >>"$output"
    fi
  done <"$ENV_FILE"

  if [ "$found" -eq 0 ]; then
    printf '%s=%s\n' "$key" "$(quote_env_value "$value")" >>"$output"
  fi

  chmod 600 "$output"
  mv -- "$output" "$ENV_FILE"
}

backup="${ENV_FILE}.before-integrations.$(date +%Y%m%d-%H%M%S)"
cp --preserve=mode,ownership,timestamps -- "$ENV_FILE" "$backup"

set_env_value NAVIDROME_USER "$navidrome_user"
set_env_value NAVIDROME_PASSWORD "$navidrome_password"
set_env_value NAVIDROME_ADMIN_USERNAME "$navidrome_user"
set_env_value NAVIDROME_ADMIN_PASSWORD "$navidrome_password"
set_env_value AUDIOBOOKSHELF_API_TOKEN "$audiobookshelf_token"
set_env_value AUDIOBOOKSHELF_LIBRARY_ID "$audiobookshelf_library_id"

unset navidrome_password audiobookshelf_token
chmod 600 "$ENV_FILE"

cd "$REPO_DIR"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps --force-recreate pimedia

for _ in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    printf '\nPiMedia integrations configured successfully.\n'
    printf 'Environment backup: %s\n' "$backup"
    exit 0
  fi
  sleep 2
done

printf 'PiMedia did not become healthy. Restore the environment backup: %s\n' "$backup" >&2
exit 1
