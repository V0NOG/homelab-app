#!/usr/bin/env bash
# One-time setup for Audiobookshelf and Immich on the Mac stack.
#
# Prompts for an admin username/email and password for each (creating the
# admin account if the service is still uninitialised), then:
#   - Audiobookshelf: makes sure an "Audiobooks" library on /audiobooks exists
#     and stores AUDIOBOOKSHELF_API_TOKEN + AUDIOBOOKSHELF_LIBRARY_ID
#   - Immich: creates a scoped "PiMedia user management" API key and stores
#     IMMICH_API_KEY
# Values are written to ops/mac/.env (never printed) and PiMedia is recreated.
#
#   ./ops/mac/configure-services.sh
set -Eeuo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE="ops/mac/.env"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f ops/mac/docker-compose.yml)
ABS_URL="http://127.0.0.1:13379"
IMMICH_URL="http://127.0.0.1:2283/api"

tmp_dir="$(mktemp -d)"
chmod 700 "$tmp_dir"
trap 'rm -rf "$tmp_dir"' EXIT

json() { python3 -c "$1" "${@:2}"; }

set_env() {  # set_env KEY VALUE  (value read from stdin-safe argv, not echoed)
  python3 - "$ENV_FILE" "$1" "$2" <<'PY'
import sys, re
path, key, value = sys.argv[1:4]
lines = [l for l in open(path).read().splitlines() if not l.startswith(key + "=")]
lines.append(f"{key}={value}")
open(path, "w").write("\n".join(lines) + "\n")
PY
}

# ── Audiobookshelf ───────────────────────────────────────────────────────
printf '\n== Audiobookshelf ==\n'
abs_init="$(curl -fsS "$ABS_URL/status" | json 'import json,sys; print(json.load(sys.stdin).get("isInit"))')"
if [ "$abs_init" != "True" ]; then
  printf 'Audiobookshelf has no admin yet; this creates the root account.\n'
fi
read -r -p 'Audiobookshelf admin username [root]: ' abs_user
abs_user="${abs_user:-root}"
read -r -s -p 'Audiobookshelf admin password: ' abs_pass; printf '\n'
[ -n "$abs_pass" ] || { echo 'Password is required.' >&2; exit 1; }

if [ "$abs_init" != "True" ]; then
  printf '%s' "$abs_pass" | json 'import json,sys; print(json.dumps({"newRoot":{"username":sys.argv[1],"password":sys.stdin.read()}}))' "$abs_user" \
    | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$ABS_URL/init" >/dev/null
fi
printf '%s' "$abs_pass" | json 'import json,sys; print(json.dumps({"username":sys.argv[1],"password":sys.stdin.read()}))' "$abs_user" \
  | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$ABS_URL/login" >"$tmp_dir/abs-login.json" \
  || { echo 'Audiobookshelf rejected those credentials. Nothing changed.' >&2; exit 1; }
unset abs_pass
abs_token="$(json 'import json,sys; print(json.load(open(sys.argv[1])).get("user",{}).get("token",""))' "$tmp_dir/abs-login.json")"
[ -n "$abs_token" ] || { echo 'Audiobookshelf returned no API token.' >&2; exit 1; }
printf 'Authorization: Bearer %s\n' "$abs_token" >"$tmp_dir/abs-header"

find_lib='import json,sys
libs=json.load(open(sys.argv[1])).get("libraries",[])
for l in libs:
    if any(f.get("fullPath")=="/audiobooks" for f in l.get("folders",[])):
        print(l["id"]); break'
curl -fsS -H @"$tmp_dir/abs-header" "$ABS_URL/api/libraries" >"$tmp_dir/abs-libs.json"
abs_lib="$(json "$find_lib" "$tmp_dir/abs-libs.json")"
if [ -z "$abs_lib" ]; then
  printf 'Creating the Audiobooks library on /audiobooks.\n'
  curl -fsS -H @"$tmp_dir/abs-header" -H 'Content-Type: application/json' \
    --data '{"name":"Audiobooks","folders":[{"fullPath":"/audiobooks"}],"mediaType":"book","provider":"audible"}' \
    "$ABS_URL/api/libraries" >/dev/null
  curl -fsS -H @"$tmp_dir/abs-header" "$ABS_URL/api/libraries" >"$tmp_dir/abs-libs.json"
  abs_lib="$(json "$find_lib" "$tmp_dir/abs-libs.json")"
fi
[ -n "$abs_lib" ] || { echo 'Could not find or create the Audiobooks library.' >&2; exit 1; }
set_env AUDIOBOOKSHELF_API_TOKEN "$abs_token"
set_env AUDIOBOOKSHELF_LIBRARY_ID "$abs_lib"
printf 'Audiobookshelf connected.\n'

# ── Immich ───────────────────────────────────────────────────────────────
printf '\n== Immich ==\n'
immich_init="$(curl -fsS "$IMMICH_URL/server/config" | json 'import json,sys; print(json.load(sys.stdin).get("isInitialized"))')"
if [ "$immich_init" != "True" ]; then
  printf 'Immich has no admin yet; this creates the administrator account.\n'
fi
read -r -p 'Immich admin email: ' im_email
read -r -s -p 'Immich admin password: ' im_pass; printf '\n'
[ -n "$im_email" ] && [ -n "$im_pass" ] || { echo 'Email and password are required.' >&2; exit 1; }

if [ "$immich_init" != "True" ]; then
  read -r -p 'Your name for Immich [Admin]: ' im_name
  printf '%s' "$im_pass" | json 'import json,sys; print(json.dumps({"email":sys.argv[1],"password":sys.stdin.read(),"name":sys.argv[2]}))' "$im_email" "${im_name:-Admin}" \
    | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$IMMICH_URL/auth/admin-sign-up" >/dev/null
fi
printf '%s' "$im_pass" | json 'import json,sys; print(json.dumps({"email":sys.argv[1],"password":sys.stdin.read()}))' "$im_email" \
  | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$IMMICH_URL/auth/login" >"$tmp_dir/im-login.json" \
  || { echo 'Immich rejected those credentials. Nothing else changed.' >&2; exit 1; }
unset im_pass
im_session="$(json 'import json,sys; print(json.load(open(sys.argv[1])).get("accessToken",""))' "$tmp_dir/im-login.json")"
printf 'Authorization: Bearer %s\n' "$im_session" >"$tmp_dir/im-header"
json 'import json; print(json.dumps({"name":"PiMedia user management","permissions":["adminUser.create","adminUser.read","adminUser.update"]}))' \
  | curl -fsS -H @"$tmp_dir/im-header" -H 'Content-Type: application/json' --data-binary @- \
      "$IMMICH_URL/api-keys" >"$tmp_dir/im-key.json"
im_key="$(json 'import json,sys; print(json.load(open(sys.argv[1])).get("secret",""))' "$tmp_dir/im-key.json")"
[ -n "$im_key" ] || { echo 'Immich did not return an API key.' >&2; exit 1; }
curl -fsS -X POST -H @"$tmp_dir/im-header" "$IMMICH_URL/auth/logout" >/dev/null || true
set_env IMMICH_API_KEY "$im_key"
printf 'Immich connected.\n'

# ── Apply ────────────────────────────────────────────────────────────────
printf '\nRestarting PiMedia with the new settings…\n'
"${COMPOSE[@]}" up -d --no-deps --force-recreate pimedia >/dev/null
for _ in $(seq 1 30); do
  curl -fsS http://127.0.0.1:8009/health >/dev/null 2>&1 && { printf 'Done. Everything is connected.\n'; exit 0; }
  sleep 2
done
echo 'PiMedia did not come back healthy; check: docker logs mac-pimedia' >&2
exit 1
