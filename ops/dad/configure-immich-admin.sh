#!/usr/bin/env bash
set -Eeuo pipefail

readonly ENV_FILE="${PIMEDIA_ENV_FILE:-/srv/compose/media-stack/.env}"
readonly REPO_DIR="${PIMEDIA_REPO_DIR:-/srv/compose/media-stack/homelab-app}"
readonly COMPOSE_FILE="${PIMEDIA_COMPOSE_FILE:-ops/dad/docker-compose.yml}"
readonly PIMEDIA_SERVICE="${PIMEDIA_SERVICE:-pimedia}"
readonly IMMICH_URL="${IMMICH_API_BASE:-http://127.0.0.1:2283/api}"
readonly HEALTH_URL="${PIMEDIA_HEALTH_URL:-http://127.0.0.1:8009/health}"

if [ ! -f "$ENV_FILE" ]; then
  printf 'Missing %s\n' "$ENV_FILE" >&2
  exit 1
fi

for command in curl docker python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf 'Required command is missing: %s\n' "$command" >&2
    exit 1
  fi
done

tmp_dir="$(mktemp -d)"
trap 'rm -rf -- "$tmp_dir"' EXIT

printf 'Configure scoped Immich user management for PiMedia\n'
printf 'The password and resulting key remain on this VM and are never printed or sent to GitHub.\n\n'

read -r -p 'Immich administrator email: ' immich_admin_email
read -r -s -p 'Immich administrator password: ' immich_admin_password
printf '\n'

if [ -z "$immich_admin_email" ] || [ -z "$immich_admin_password" ]; then
  printf 'Immich administrator email and password are required.\n' >&2
  exit 1
fi

if ! printf '%s' "$immich_admin_password" \
  | python3 -c 'import json,sys; print(json.dumps({"email":sys.argv[1],"password":sys.stdin.read()}))' "$immich_admin_email" \
  | curl -fsS -H 'Content-Type: application/json' --data-binary @- \
      "${IMMICH_URL}/auth/login" >"${tmp_dir}/login.json"; then
  printf 'Immich rejected those credentials. No configuration was changed.\n' >&2
  exit 1
fi
unset immich_admin_password

immich_token="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("accessToken", ""))' "${tmp_dir}/login.json")"
immich_is_admin="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("yes" if d.get("isAdmin") else "no")' "${tmp_dir}/login.json")"
if [ -z "$immich_token" ] || [ "$immich_is_admin" != "yes" ]; then
  printf 'That Immich account is not an administrator. No configuration was changed.\n' >&2
  exit 1
fi

printf 'x-immich-user-token: %s\n' "$immich_token" >"${tmp_dir}/session-header"
chmod 600 "${tmp_dir}/session-header"
python3 -c 'import json; print(json.dumps({"name":"PiMedia central user management","permissions":["adminUser.create","adminUser.read","adminUser.update"]}))' \
  | curl -fsS -H @"${tmp_dir}/session-header" -H 'Content-Type: application/json' --data-binary @- \
      "${IMMICH_URL}/api-keys" >"${tmp_dir}/api-key.json"
unset immich_token

immich_api_key="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("secret", ""))' "${tmp_dir}/api-key.json")"
if [ -z "$immich_api_key" ]; then
  printf 'Immich did not return an API key. No configuration was changed.\n' >&2
  exit 1
fi

printf 'x-api-key: %s\n' "$immich_api_key" >"${tmp_dir}/api-key-header"
chmod 600 "${tmp_dir}/api-key-header"
if ! curl -fsS -H @"${tmp_dir}/api-key-header" "${IMMICH_URL}/admin/users" >"${tmp_dir}/users.json"; then
  printf 'The new Immich key could not list users. No configuration was changed.\n' >&2
  exit 1
fi

user_count="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(len(d) if isinstance(d,list) else 0)' "${tmp_dir}/users.json")"
read -r -p 'Default email domain for new Immich users [pimedia.local]: ' immich_email_domain
immich_email_domain="${immich_email_domain:-pimedia.local}"
if [[ "$immich_email_domain" == *"@"* || "$immich_email_domain" == *" "* || "$immich_email_domain" != *.* ]]; then
  printf 'The email domain is invalid. No configuration was changed.\n' >&2
  exit 1
fi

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

backup="${ENV_FILE}.before-immich-admin.$(date +%Y%m%d-%H%M%S)"
cp --preserve=mode,ownership,timestamps -- "$ENV_FILE" "$backup"
set_env_value IMMICH_API_KEY "$immich_api_key"
set_env_value IMMICH_EMAIL_DOMAIN "$immich_email_domain"
unset immich_api_key
chmod 600 "$ENV_FILE"

cd "$REPO_DIR"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps --force-recreate "$PIMEDIA_SERVICE"
for _ in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    printf '\nImmich user management configured; %s existing Immich users are visible.\n' "$user_count"
    printf 'Environment backup: %s\n' "$backup"
    exit 0
  fi
  sleep 2
done

printf 'PiMedia did not become healthy. Restore the environment backup: %s\n' "$backup" >&2
exit 1
