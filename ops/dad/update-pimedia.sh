#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPO_DIR="/srv/compose/media-stack/homelab-app"
readonly COMPOSE_FILE="ops/dad/docker-compose.yml"
readonly ENV_FILE="/srv/compose/media-stack/.env"
readonly HEALTH_URL="http://127.0.0.1:8009/health"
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

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  log "Tracked files are modified; refusing automatic deployment"
  exit 1
fi

git fetch --quiet origin dad-stable
target_commit="$(git rev-parse "$STABLE_REF")"
current_commit="$(git rev-parse HEAD)"

if [ "$target_commit" = "$current_commit" ]; then
  log "Already running stable commit ${current_commit:0:12}"
  exit 0
fi

rollback() {
  log "Deployment failed; rolling back to ${current_commit:0:12}"
  git checkout --quiet --detach "$current_commit"
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build --quiet pimedia
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps pimedia
}

log "Deploying stable commit ${target_commit:0:12}"
git checkout --quiet --detach "$target_commit"

if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build --quiet pimedia; then
  rollback
  exit 1
fi

if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps pimedia; then
  rollback
  exit 1
fi

for _ in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null; then
    log "Deployment healthy at ${target_commit:0:12}"
    exit 0
  fi
  sleep 2
done

rollback
exit 1
