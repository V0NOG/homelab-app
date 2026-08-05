#!/usr/bin/env bash
set -Eeuo pipefail

readonly UPDATE_SCRIPT="/srv/compose/media-stack/homelab-app/ops/dad/update-pimedia.sh"
readonly LOG_FILE="/srv/appdata/pimedia/update.log"
readonly CRON_LINE="*/15 * * * * $UPDATE_SCRIPT >> $LOG_FILE 2>&1"

mkdir -p "$(dirname "$LOG_FILE")"
touch "$LOG_FILE"

existing="$(crontab -l 2>/dev/null || true)"
if printf '%s\n' "$existing" | grep -Fqx "$CRON_LINE"; then
  printf 'PiMedia update cron is already installed.\n'
  exit 0
fi

{
  if [ -n "$existing" ]; then
    printf '%s\n' "$existing"
  fi
  printf '%s\n' "$CRON_LINE"
} | crontab -

printf 'Installed PiMedia update check every 15 minutes.\n'

