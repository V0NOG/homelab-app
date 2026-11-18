#!/bin/sh
set -eu

cd "$(dirname "$0")"

case "${1:-}" in
  ""|--build) ;;
  *) printf 'Usage: %s [--build]\n' "$0" >&2; exit 2 ;;
esac

PIMEDIA_ENV_FILE=${PIMEDIA_ENV_FILE:-/home/von/homelab-app/.env.docker}
export PIMEDIA_ENV_FILE
if [ ! -r "$PIMEDIA_ENV_FILE" ]; then
  printf 'Atrium settings are missing or unreadable at %s. Restore the existing settings before updating.\n' "$PIMEDIA_ENV_FILE" >&2
  exit 1
fi
if ! mountpoint -q /mnt/media; then
  printf '%s\n' '/mnt/media is not mounted. Restore the NAS mount before updating Atrium.' >&2
  exit 1
fi

if [ "${1:-}" = --build ]; then
  docker compose -f docker-compose.yml build homelab
  docker compose -f docker-compose.yml up -d --no-deps --no-build --wait --wait-timeout 120 homelab
else
  docker compose -f docker-compose.yml -f docker-compose.release.yml pull homelab
  docker compose -f docker-compose.yml -f docker-compose.release.yml up -d --no-deps --no-build --wait --wait-timeout 120 homelab
fi
