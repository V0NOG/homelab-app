#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPO_DIR="/srv/compose/media-stack/homelab-app"
readonly COMPOSE_FILE="ops/dad/docker-compose.yml"
readonly ENV_FILE="/srv/compose/media-stack/.env"
readonly HEALTH_URL="http://127.0.0.1:8009/health"
readonly WORKOUT_HEALTH_URL="http://127.0.0.1:5050/health"
readonly WORKOUT_WEB_URL="http://127.0.0.1:8445/"
readonly STABLE_REF="refs/remotes/origin/dad-stable"

log() {
  printf '%s %s\n' "$(date --iso-8601=seconds)" "$*"
}

exec 9>"/tmp/pimedia-dad-update.lock"
if ! flock -n 9; then
  log "Another update is already running; exiting"
  exit 0
fi

cd "$REPO_DIR"

media_host_path="$(awk -F= '$1 == "MEDIA_HOST_PATH" { print substr($0, index($0, "=") + 1) }' "$ENV_FILE" | tail -n 1)"
media_host_path="${media_host_path:-/mnt/media}"
media_host_path="${media_host_path#\"}"
media_host_path="${media_host_path%\"}"
media_host_path="${media_host_path#\'}"
media_host_path="${media_host_path%\'}"
case "$media_host_path" in
  /*) ;;
  *)
    log "MEDIA_HOST_PATH must be an absolute path"
    exit 1
    ;;
esac
if ! timeout --kill-after=2s 10s mkdir -p \
    "$media_host_path/Downloads/Torrents/complete" \
    "$media_host_path/Downloads/Torrents/incomplete"; then
  log "NAS media path is unavailable; leaving the current deployment untouched"
  exit 1
fi

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  log "Tracked files are modified; refusing automatic deployment"
  exit 1
fi

if ! timeout --kill-after=5s 120s git fetch --quiet origin dad-stable; then
  log "Could not fetch dad-stable within 120 seconds; leaving the current deployment untouched"
  exit 1
fi
target_commit="$(git rev-parse "$STABLE_REF")"
current_commit="$(git rev-parse HEAD)"

if [ "$target_commit" = "$current_commit" ]; then
  if curl --connect-timeout 2 --max-time 5 -fsS "$HEALTH_URL" >/dev/null \
      && curl --connect-timeout 2 --max-time 5 -fsS "$WORKOUT_HEALTH_URL" >/dev/null \
      && curl --connect-timeout 2 --max-time 5 -fsS "$WORKOUT_WEB_URL" >/dev/null; then
    log "Already running healthy stable commit ${current_commit:0:12}"
    exit 0
  fi
  log "Stable commit ${current_commit:0:12} is not fully healthy; redeploying it"
fi

rollback() {
  log "Deployment failed; rolling back to ${current_commit:0:12}"
  git checkout --quiet --detach "$current_commit"
  if docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" config --services | grep -qx workout-api; then
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build --quiet pimedia workout-api workout-web
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d transmission pimedia workout-mongo workout-api workout-web workout-proxy
  else
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build --quiet pimedia
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps pimedia
    docker stop dad-workout-lan-proxy dad-workout-web dad-workout-api dad-workout-mongo >/dev/null 2>&1 || true
  fi
}

log "Deploying stable commit ${target_commit:0:12}"
git checkout --quiet --detach "$target_commit"

if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build --quiet pimedia workout-api workout-web; then
  rollback
  exit 1
fi

if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d transmission pimedia workout-mongo workout-api workout-web workout-proxy; then
  rollback
  exit 1
fi

for _ in $(seq 1 30); do
  if curl --connect-timeout 2 --max-time 5 -fsS "$HEALTH_URL" >/dev/null \
      && curl --connect-timeout 2 --max-time 5 -fsS "$WORKOUT_HEALTH_URL" >/dev/null \
      && curl --connect-timeout 2 --max-time 5 -fsS "$WORKOUT_WEB_URL" >/dev/null; then
    log "Deployment healthy at ${target_commit:0:12}"
    exit 0
  fi
  sleep 2
done

rollback
exit 1
