#!/bin/sh
# Publish friendly .local names for this Mac over Bonjour so phones, TVs and
# laptops on the LAN can open http://pimedia.local etc. The Caddy proxy in
# docker-compose.yml maps each name to its service. Re-publishes when the
# Mac's LAN address changes. Run by the LaunchAgent from install-mdns.sh.
set -u
NAMES="${MDNS_NAMES:-pimedia jellyfin navidrome audiobookshelf immich}"
PIDS=""

current_ip() {
  for ifc in en0 en1; do
    ip=$(ipconfig getifaddr "$ifc" 2>/dev/null) && [ -n "$ip" ] && { echo "$ip"; return; }
  done
}

stop_all() { [ -n "$PIDS" ] && kill $PIDS 2>/dev/null; PIDS=""; }
trap 'stop_all; exit 0' INT TERM

published=""
while :; do
  ip=$(current_ip)
  if [ "$ip" != "$published" ]; then
    stop_all
    if [ -n "$ip" ]; then
      for n in $NAMES; do
        dns-sd -P "$n" _http._tcp local 80 "$n.local" "$ip" path=/ >/dev/null 2>&1 &
        PIDS="$PIDS $!"
      done
      echo "$(date '+%F %T') published $NAMES -> $ip"
    fi
    published="$ip"
  fi
  sleep 30
done
