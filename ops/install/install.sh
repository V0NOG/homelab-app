#!/usr/bin/env bash
# PiMedia installer: one command from Docker to a running server.
#
#   mkdir -p ~/pimedia-installer && docker run --rm ghcr.io/v0nog/pimedia installer \
#     | tar -xz -C ~/pimedia-installer && ~/pimedia-installer/install.sh
#
#   ./install.sh --yes                # accept every default
#   ./install.sh --media /mnt/nas --existing jellyfin
#
# It checks Docker, picks folders, generates secrets, starts PiMedia with
# Jellyfin, Navidrome, Audiobookshelf and Transmission (minus any you already
# run), then prints the address and the one-time setup code for the wizard.
# Re-running it keeps your secrets and data and just updates the containers.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"
# Run from a source checkout (ops/install/), PiMedia can also be built here.
BUILD_FILE="$SCRIPT_DIR/docker-compose.build.yml"
SOURCE_CHECKOUT=0
[ -f "$SCRIPT_DIR/../pimedia/Dockerfile" ] && [ -f "$BUILD_FILE" ] && SOURCE_CHECKOUT=1
BUILD=0
HOME_DIR="${PIMEDIA_HOME:-$HOME/pimedia}"
MEDIA_DIR=""
EXISTING=""
ASSUME_YES=0
START=1

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
warn() { printf '\033[33m! %s\033[0m\n' "$*" >&2; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --dir DIR         where PiMedia keeps its settings and app data (default ~/pimedia)
  --media DIR       your media library (default DIR/media); Movies, TV, Music,
                    Audiobooks and Books folders are created inside it
  --existing LIST   services you already run, comma-separated:
                    jellyfin,navidrome,audiobookshelf,transmission
                    (or "none" to bundle everything without asking)
  --yes             don't ask; use the defaults and the flags given
  --no-start        write the settings but don't start anything
  --build           build PiMedia from this source checkout instead of
                    downloading the published image
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) HOME_DIR="$2"; shift 2 ;;
    --media) MEDIA_DIR="$2"; shift 2 ;;
    --existing) EXISTING="$2"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --no-start) START=0; shift ;;
    --build) BUILD=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option $1 (try --help)" ;;
  esac
done

ask() { # ask VAR "Question" default
  local __var="$1" __q="$2" __def="$3" __ans=""
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then printf -v "$__var" '%s' "$__def"; return; fi
  read -r -p "  $__q [$__def]: " __ans || true
  printf -v "$__var" '%s' "${__ans:-$__def}"
}

yesno() { # yesno "Question" default(y|n) -> exit status
  local ans=""
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then [ "$2" = y ]; return; fi
  read -r -p "  $1 [$( [ "$2" = y ] && echo Y/n || echo y/N )]: " ans || true
  ans="${ans:-$2}"
  case "$ans" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

random_hex() { # random_hex BYTES
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"
  else head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

port_busy() {
  if command -v ss >/dev/null 2>&1; then ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1\$"
  elif command -v lsof >/dev/null 2>&1; then lsof -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else return 1; fi
}

free_port() { # free_port START -> first free port from START
  local p="$1"
  while port_busy "$p"; do p=$((p + 1)); done
  echo "$p"
}

env_get() { # env_get KEY FILE
  [ -f "$2" ] && sed -n "s/^$1=//p" "$2" | tail -n1 || true
}

bold "PiMedia installer"

# ── 1. Docker ──────────────────────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1; then
  warn "Docker isn't installed."
  case "$(uname -s)" in
    Linux)
      info "Install it with Docker's official script, then run this installer again:"
      info "  curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker \"\$USER\""
      info "(log out and back in afterwards so the docker group applies)" ;;
    Darwin) info "Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it." ;;
    *) info "Install Docker from https://docs.docker.com/get-docker/" ;;
  esac
  exit 1
fi
docker info >/dev/null 2>&1 || die "Docker is installed but not running, or you can't use it. Start Docker (or add yourself to the docker group) and try again."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing. Update Docker, or install the docker-compose-plugin package."
info "✓ Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo ready)"

# ── 2. Folders ─────────────────────────────────────────────────────────────
ENV_FILE="$HOME_DIR/.env"
FIRST_INSTALL=1
[ -f "$ENV_FILE" ] && FIRST_INSTALL=0

if [ "$FIRST_INSTALL" = 1 ]; then
  bold "Where should things live?"
  ask HOME_DIR "PiMedia settings and app data" "$HOME_DIR"
  ENV_FILE="$HOME_DIR/.env"
  ask MEDIA_DIR "Your media library (movies, shows, music, books)" "${MEDIA_DIR:-$HOME_DIR/media}"
else
  MEDIA_DIR="${MEDIA_DIR:-$(env_get PIMEDIA_MEDIA "$ENV_FILE")}"
  EXISTING="${EXISTING:-$(env_get PIMEDIA_EXISTING "$ENV_FILE")}"
  info "✓ Updating the install in $HOME_DIR"
fi
case "$HOME_DIR" in /*) ;; *) HOME_DIR="$PWD/$HOME_DIR"; ENV_FILE="$HOME_DIR/.env" ;; esac
case "$MEDIA_DIR" in /*) ;; *) MEDIA_DIR="$PWD/$MEDIA_DIR" ;; esac

mkdir -p "$HOME_DIR"/appdata/{pimedia/user_data/_system,pimedia/runtime,pimedia/music-requests,pimedia/beets,jellyfin/config,jellyfin/cache,navidrome,audiobookshelf/config,audiobookshelf/metadata,transmission}
mkdir -p "$MEDIA_DIR"/{Movies,TV,Music,PrivateMusic,Audiobooks,Books,YouTube,Downloads/Torrents/_staging}

# ── 3. Which services to bundle ────────────────────────────────────────────
if [ "$FIRST_INSTALL" = 1 ] && [ -z "$EXISTING" ]; then
  bold "Services"
  info "PiMedia brings Jellyfin (video), Navidrome (music), Audiobookshelf"
  info "(audiobooks) and Transmission (downloads). Skip any you already run;"
  info "the setup wizard will ask for its address instead."
  picks=()
  for svc in jellyfin navidrome audiobookshelf transmission; do
    hint=""
    case "$svc" in
      jellyfin) port_busy 8096 && hint=" (something already uses port 8096)" ;;
      navidrome) port_busy 4533 && hint=" (something already uses port 4533)" ;;
      audiobookshelf) port_busy 13378 && hint=" (something already uses port 13378)" ;;
    esac
    def=n; [ -n "$hint" ] && def=y
    yesno "Already running your own ${svc}?${hint}" "$def" && picks+=("$svc")
  done
  EXISTING="$(IFS=,; echo "${picks[*]:-}")"
fi

PROFILES=()
for svc in jellyfin navidrome audiobookshelf transmission; do
  case ",$EXISTING," in *",$svc,"*) ;; *) PROFILES+=("$svc") ;; esac
done
COMPOSE_PROFILES="$(IFS=,; echo "${PROFILES[*]:-}")"

# ── 4. Settings and secrets (kept across re-runs) ──────────────────────────
JWT_SECRET="$(env_get JWT_SECRET "$ENV_FILE")"; JWT_SECRET="${JWT_SECRET:-$(random_hex 32)}"
TORRENT_API_KEY="$(env_get TORRENT_API_KEY "$ENV_FILE")"; TORRENT_API_KEY="${TORRENT_API_KEY:-$(random_hex 16)}"
TR_USER="$(env_get TRANSMISSION_USERNAME "$ENV_FILE")"; TR_USER="${TR_USER:-pimedia}"
TR_PASS="$(env_get TRANSMISSION_PASSWORD "$ENV_FILE")"; TR_PASS="${TR_PASS:-$(random_hex 16)}"
PORT="$(env_get PIMEDIA_PORT "$ENV_FILE")"; PORT="${PORT:-8009}"
if [ "$FIRST_INSTALL" = 1 ] && port_busy "$PORT"; then
  PORT="$(free_port "$PORT")"
  warn "Port 8009 is in use; PiMedia will use $PORT instead."
fi
# A bundled service whose usual port is taken moves to the next free one.
pick_port() { # pick_port KEY DEFAULT
  local cur; cur="$(env_get "$1" "$ENV_FILE")"
  if [ -n "$cur" ]; then echo "$cur"; elif [ "$FIRST_INSTALL" = 1 ]; then free_port "$2"; else echo "$2"; fi
}
JELLYFIN_PORT="$(pick_port JELLYFIN_PORT 8096)"
NAVIDROME_PORT="$(pick_port NAVIDROME_PORT 4533)"
AUDIOBOOKSHELF_PORT="$(pick_port AUDIOBOOKSHELF_PORT 13378)"
TRANSMISSION_WEB_PORT="$(pick_port TRANSMISSION_WEB_PORT 9091)"
TORRENT_PEER_PORT="$(pick_port TORRENT_PEER_PORT 51413)"
for pair in "jellyfin:Jellyfin:$JELLYFIN_PORT:8096" "navidrome:Navidrome:$NAVIDROME_PORT:4533" \
            "audiobookshelf:Audiobookshelf:$AUDIOBOOKSHELF_PORT:13378" \
            "transmission:Transmission web:$TRANSMISSION_WEB_PORT:9091" "transmission:BitTorrent peers:$TORRENT_PEER_PORT:51413"; do
  IFS=: read -r svc name now usual <<EOF2
$pair
EOF2
  case ",$COMPOSE_PROFILES," in *",$svc,"*) ;; *) continue ;; esac
  if [ "$FIRST_INSTALL" = 1 ] && [ "$now" != "$usual" ]; then
    warn "Port $usual is in use; $name will use $now instead."
  fi
done

TZ_NAME="$(env_get TZ "$ENV_FILE")"
if [ -z "$TZ_NAME" ]; then
  TZ_NAME="$( (timedatectl show -p Timezone --value 2>/dev/null) || true)"
  [ -z "$TZ_NAME" ] && [ -L /etc/localtime ] && TZ_NAME="$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')"
  TZ_NAME="${TZ_NAME:-Etc/UTC}"
fi

has() { case ",$COMPOSE_PROFILES," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

MANAGED_KEYS="PIMEDIA_HOME|PIMEDIA_MEDIA|PIMEDIA_EXISTING|COMPOSE_PROFILES|PIMEDIA_PORT|JELLYFIN_PORT|NAVIDROME_PORT|AUDIOBOOKSHELF_PORT|TRANSMISSION_WEB_PORT|TORRENT_PEER_PORT|PUID|PGID|TZ|JWT_SECRET|TORRENT_API_KEY|JELLYFIN_URL|NAVIDROME_URL|AUDIOBOOKSHELF_URL|TRANSMISSION_HOST|TRANSMISSION_PORT|TRANSMISSION_USERNAME|TRANSMISSION_PASSWORD"
umask 077
{
  echo "# Written by ops/install/install.sh. Secrets live here only; keep this file private."
  echo "PIMEDIA_HOME=$HOME_DIR"
  echo "PIMEDIA_MEDIA=$MEDIA_DIR"
  echo "PIMEDIA_EXISTING=$EXISTING"
  echo "COMPOSE_PROFILES=$COMPOSE_PROFILES"
  echo "PIMEDIA_PORT=$PORT"
  has jellyfin && echo "JELLYFIN_PORT=$JELLYFIN_PORT"
  has navidrome && echo "NAVIDROME_PORT=$NAVIDROME_PORT"
  has audiobookshelf && echo "AUDIOBOOKSHELF_PORT=$AUDIOBOOKSHELF_PORT"
  echo "PUID=$(id -u)"
  echo "PGID=$(id -g)"
  echo "TZ=$TZ_NAME"
  echo "JWT_SECRET=$JWT_SECRET"
  echo "TORRENT_API_KEY=$TORRENT_API_KEY"
  has jellyfin && echo "JELLYFIN_URL=http://jellyfin:8096"
  has navidrome && echo "NAVIDROME_URL=http://navidrome:4533"
  has audiobookshelf && echo "AUDIOBOOKSHELF_URL=http://audiobookshelf:80"
  if has transmission; then
    echo "TRANSMISSION_WEB_PORT=$TRANSMISSION_WEB_PORT"
    echo "TORRENT_PEER_PORT=$TORRENT_PEER_PORT"
    echo "TRANSMISSION_HOST=transmission"
    echo "TRANSMISSION_PORT=9091"
    echo "TRANSMISSION_USERNAME=$TR_USER"
    echo "TRANSMISSION_PASSWORD=$TR_PASS"
  fi
  echo "# ── your settings (kept when the installer runs again) ──"
  # Anything the owner added by hand: every key the installer doesn't manage.
  if [ -f "$ENV_FILE" ]; then
    grep -Ev "^(#|$|(${MANAGED_KEYS})=)" "$ENV_FILE" || true
  fi
} > "$ENV_FILE.new"
mv "$ENV_FILE.new" "$ENV_FILE"
chmod 600 "$ENV_FILE"
umask 022

# The wizard runs until the owner finishes it, even though JELLYFIN_URL is set.
SYSTEM_DIR="$HOME_DIR/appdata/pimedia/user_data/_system"
if [ ! -f "$SYSTEM_DIR/setup_complete" ]; then
  date +%s > "$SYSTEM_DIR/setup_pending"
fi
info "✓ Settings saved to $ENV_FILE"

[ "$BUILD" = 1 ] && [ "$SOURCE_CHECKOUT" = 0 ] && die "--build needs the PiMedia source code; run it from ops/install/ in a checkout."

# Keep a copy of the installer with the install, so updating is always
# "~/pimedia/install.sh" whichever way PiMedia was first installed.
if [ "$SCRIPT_DIR" != "$HOME_DIR" ] && [ "$SOURCE_CHECKOUT" = 0 ]; then
  cp "$SCRIPT_DIR/install.sh" "$SCRIPT_DIR/docker-compose.yml" "$HOME_DIR/"
  [ -f "$SCRIPT_DIR/README.md" ] && cp "$SCRIPT_DIR/README.md" "$HOME_DIR/INSTALL.md"
  chmod 755 "$HOME_DIR/install.sh"
  COMPOSE_FILE="$HOME_DIR/docker-compose.yml"
fi

IMAGE="$(env_get PIMEDIA_IMAGE "$ENV_FILE")"; IMAGE="${IMAGE:-ghcr.io/v0nog/pimedia:latest}"
# Updating an image install: take the installer and compose file from the new
# image, so new services and settings arrive with it. mv swaps the files
# without touching the copy of this script that is running now.
if [ "$START" = 1 ] && [ "$SOURCE_CHECKOUT" = 0 ] && [ "$FIRST_INSTALL" = 0 ]; then
  fresh="$(mktemp -d)"
  if docker run --rm --pull always "$IMAGE" installer 2>/dev/null | tar -xz -C "$fresh" 2>/dev/null \
     && [ -s "$fresh/docker-compose.yml" ]; then
    mv "$fresh/docker-compose.yml" "$HOME_DIR/docker-compose.yml"
    mv "$fresh/install.sh" "$HOME_DIR/install.sh" && chmod 755 "$HOME_DIR/install.sh"
    [ -f "$fresh/README.md" ] && mv "$fresh/README.md" "$HOME_DIR/INSTALL.md"
    info "✓ Installer files updated from the latest PiMedia"
  fi
  rm -rf "$fresh"
fi

COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
if [ "$BUILD" = 1 ]; then COMPOSE+=(-f "$BUILD_FILE"); fi

if [ "$START" = 0 ]; then
  bold "Done. Start it with:"
  info "${COMPOSE[*]} up -d"
  exit 0
fi

# ── 5. Start ───────────────────────────────────────────────────────────────
if [ "$BUILD" = 1 ]; then
  bold "Building PiMedia from source (a few minutes the first time)…"
  "${COMPOSE[@]}" build pimedia
else
  bold "Downloading PiMedia and the services it needs…"
  if ! "${COMPOSE[@]}" pull --quiet; then
    if [ "$SOURCE_CHECKOUT" = 1 ]; then
      warn "Couldn't download the published image; building it from this checkout instead."
      COMPOSE+=(-f "$BUILD_FILE")
      "${COMPOSE[@]}" build pimedia
    else
      die "Couldn't download PiMedia. Check your internet connection and try again."
    fi
  fi
fi
"${COMPOSE[@]}" up -d --remove-orphans

info "Waiting for PiMedia to answer…"
ok=0
for _ in $(seq 1 90); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || die "PiMedia didn't start. See what went wrong with: docker logs pimedia"

# ── 6. Tell the owner where to go ──────────────────────────────────────────
HOST_NAME="$(hostname 2>/dev/null | sed 's/\.local$//')"
LAN_IP=""
if command -v ip >/dev/null 2>&1; then
  LAN_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n1)"
elif command -v ipconfig >/dev/null 2>&1; then
  LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
fi

CODE=""
for _ in $(seq 1 10); do
  CODE="$(cat "$SYSTEM_DIR/setup_code" 2>/dev/null || true)"
  [ -n "$CODE" ] && break
  curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/v1/setup/status" >/dev/null 2>&1 || true
  sleep 1
done

echo
bold "PiMedia is running."
info "Open it on any device on your network:"
[ -n "$LAN_IP" ] && info "  http://$LAN_IP:$PORT"
[ -n "$HOST_NAME" ] && info "  http://$HOST_NAME.local:$PORT"
info "  http://localhost:$PORT  (on this computer)"
if [ -n "$CODE" ] && [ ! -f "$SYSTEM_DIR/setup_complete" ]; then
  echo
  bold "Your setup code:  $CODE"
  info "Enter it in the browser to create your account and finish setup."
fi
ADDR="${LAN_IP:-localhost}"
moved() { [ "$1" != "$2" ] && echo " (moved from $2, which was in use)" || true; }
echo
info "The services PiMedia started:"
has jellyfin && info "  Jellyfin        http://$ADDR:$JELLYFIN_PORT$(moved "$JELLYFIN_PORT" 8096)"
has navidrome && info "  Navidrome       http://$ADDR:$NAVIDROME_PORT$(moved "$NAVIDROME_PORT" 4533)"
has audiobookshelf && info "  Audiobookshelf  http://$ADDR:$AUDIOBOOKSHELF_PORT$(moved "$AUDIOBOOKSHELF_PORT" 13378)"
has transmission && info "  Transmission    http://localhost:$TRANSMISSION_WEB_PORT (this computer only)$(moved "$TRANSMISSION_WEB_PORT" 9091)"
has transmission && info "  BitTorrent peers on port $TORRENT_PEER_PORT$(moved "$TORRENT_PEER_PORT" 51413)"
echo
info "Your media goes in $MEDIA_DIR (Movies, TV, Music, Audiobooks, Books)."
info "To update later, run: $( [ "$SOURCE_CHECKOUT" = 1 ] && echo "git pull && $SCRIPT_DIR/install.sh" || echo "$HOME_DIR/install.sh" )"
