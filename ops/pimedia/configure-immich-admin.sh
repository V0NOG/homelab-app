#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPO_DIR="/home/von/homelab-app"

PIMEDIA_ENV_FILE="${REPO_DIR}/.env.docker" \
PIMEDIA_REPO_DIR="$REPO_DIR" \
PIMEDIA_COMPOSE_FILE="ops/pimedia/docker-compose.yml" \
PIMEDIA_SERVICE="homelab" \
IMMICH_API_BASE="http://127.0.0.1:2283/api" \
PIMEDIA_HEALTH_URL="http://127.0.0.1:8009/health" \
exec "${REPO_DIR}/ops/dad/configure-immich-admin.sh"
