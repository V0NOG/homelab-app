# Atrium — Fresh Install Guide

Atrium (formerly PiMedia) is your self-hosted home for movies, music, books and manga. See [branding](docs/brand/README.md) for logo assets and compatibility names.

This guide walks through installing the homelab app on a fresh **pimedia** setup. The app runs on **pimedia**, and all media storage lives on **pinas** (the NAS). Every command is shown exactly as you need to type it.

## Quick install (recommended)

On any computer with Docker:

```sh
mkdir -p ~/pimedia-installer && docker run --rm ghcr.io/v0nog/pimedia installer \
  | tar -xz -C ~/pimedia-installer && ~/pimedia-installer/install.sh
```

It starts Atrium with Jellyfin, Navidrome, Audiobookshelf and Transmission,
then prints an address and a setup code for the first-run wizard. See
[ops/install/README.md](ops/install/README.md). The step-by-step Raspberry Pi
guide below is the manual route.

## Local showcase demo (no homelab required)

To show the complete PiMedia interface on a Mac while the Pi and NAS are
offline, run:

```bash
./demo/start.sh
```

It opens a pre-signed-in, read-only demo at `http://127.0.0.1:8009` with
fictional data across Home, torrents, queues, music, books/audiobooks, manga,
files, users, storage, and service health. It requires only macOS Python 3 and
never contacts or modifies the real homelab. See [demo/README.md](demo/README.md)
for sharing and port options.

## Local Development Tests

From this repo on your Mac:

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r backend/requirements-dev.txt
python -m pytest backend/tests
```

Frontend smoke tests use Playwright. Run the app locally, then:

```bash
npm install
PIMEDIA_BASE_URL=http://127.0.0.1:8009 npm run test:e2e
```

---

## How the Two Machines Work Together

```
pinas (NAS)                    pimedia (app server)
──────────────────             ──────────────────────────────────
Stores all media files   ───►  Mounts /mnt/media from pinas
Hard drives attached           Runs the homelab web app (port 8009)
Serves files over NFS          Runs Jellyfin (port 8096)
                               Runs Navidrome (port 4533)
                               Runs Transmission (port 9091)
```

You access everything through a web browser at `http://pimedia.local:8009`. Login uses your Jellyfin credentials.

---

## Table of Contents

1. [What This App Does](#1-what-this-app-does)
2. [Hardware You Need](#2-hardware-you-need)
3. [Flash the Operating System](#3-flash-the-operating-system)
4. [First Boot and SSH In](#4-first-boot-and-ssh-in)
5. [Initial Pi Configuration](#5-initial-pi-configuration)
6. [Mount Storage from pinas](#6-mount-storage-from-pinas)
7. [Create the Media Directory Structure](#7-create-the-media-directory-structure)
8. [Install System Packages](#8-install-system-packages)
9. [Install yt-dlp](#9-install-yt-dlp)
10. [Configure Beets (Music Tagger)](#10-configure-beets-music-tagger)
11. [Install and Configure Transmission](#11-install-and-configure-transmission)
12. [Install Jellyfin (Media Server)](#12-install-jellyfin-media-server)
13. [Install Navidrome (Music Server)](#13-install-navidrome-music-server)
14. [Deploy the Homelab App](#14-deploy-the-homelab-app)
15. [Generate Secrets and Set Environment Variables](#15-generate-secrets-and-set-environment-variables)
16. [Create the systemd Service](#16-create-the-systemd-service)
17. [First Login and Verification](#17-first-login-and-verification)
18. [Accessing Everything](#18-accessing-everything)
19. [Troubleshooting](#19-troubleshooting)

---

## 1. What This App Does

A self-hosted media management dashboard that runs on pimedia and uses pinas for storage:

- **Torrent search** — search The Pirate Bay, 1337x, and Nyaa and send downloads straight to Transmission
- **File manager** — browse, rename, and delete files on your media drives from a browser
- **Music requests** — search YouTube and download music into your Navidrome library using yt-dlp and beets
- **YouTube → Jellyfin** — download YouTube videos as MP4 files straight into Jellyfin
- **Queue view** — live download progress, music import status, and now playing
- **Settings** — service health checks, disk usage, and Navidrome account linking

---

## 2. Hardware You Need

**For pimedia** (the machine you are setting up with this guide):
- Raspberry Pi 4 (4 GB or 8 GB RAM recommended — 2 GB will work but Jellyfin will be slow)
- MicroSD card — 32 GB minimum, Class 10 or faster
- Official Raspberry Pi USB-C power supply (5V 3A). Phone chargers cause instability
- Ethernet cable — strongly recommended over WiFi

**Already assumed to exist:**
- pinas — your NAS with media storage, reachable at `pinas.local` on the same network, exporting `/mnt/media` (or similar) over NFS

---

## 3. Flash the Operating System

1. Download **Raspberry Pi Imager** on your computer: https://www.raspberrypi.com/software/

2. Insert the microSD card into your computer.

3. Open Raspberry Pi Imager and click **Choose OS**:
   - Select **Raspberry Pi OS (other)**
   - Select **Raspberry Pi OS Lite (64-bit)**
   - This is the headless version — no desktop, which is correct for a server.

4. Click **Choose Storage** and select your microSD card.

5. Click the **gear icon** (Advanced Options) before writing:
   - Check **Enable SSH** → select **Use password authentication**
   - Check **Set username and password**:
     - Username: `von`
     - Password: choose a strong password and write it down
   - Check **Set hostname**: enter `pimedia`
   - If using WiFi instead of ethernet, check **Configure wireless LAN** and enter your network details
   - Click **Save**

6. Click **Write** and wait for it to finish.

7. Eject the SD card and put it in the Raspberry Pi.

---

## 4. First Boot and SSH In

1. Plug in the ethernet cable and power supply.

2. Wait 60–90 seconds for the Pi to fully boot.

3. On your computer, open a terminal and connect:

   ```bash
   ssh von@pimedia.local
   ```

   If that does not resolve, find the Pi's IP from your router's admin page and use that:

   ```bash
   ssh von@192.168.1.XXX
   ```

   When asked "Are you sure you want to continue connecting?" type `yes` and press Enter.

4. Enter the password you set during imaging.

You are now logged into pimedia.

---

## 5. Initial Pi Configuration

### Update everything

```bash
sudo apt-get update && sudo apt-get upgrade -y
```

Takes 5–15 minutes.

### Set your timezone

Replace `Europe/London` with your actual timezone (list at https://en.wikipedia.org/wiki/List_of_tz_database_time_zones):

```bash
sudo timedatectl set-timezone Europe/London
```

Verify:

```bash
timedatectl
```

---

## 6. Mount Storage from pinas

pimedia does not have its own media drives. All media lives on pinas and is mounted over the network using NFS (Network File System).

### Install the NFS client

```bash
sudo apt-get install -y nfs-common
```

### Confirm pinas is reachable

```bash
ping -c 3 pinas.local
```

You should see replies. If not, check both machines are on the same network.

### Find out what pinas is exporting

Run this from pimedia to list what pinas is sharing over NFS:

```bash
showmount -e pinas.local
```

You will see output like:

```
Export list for pinas.local:
/mnt/storage/media  192.168.1.0/24
```

The path shown (e.g. `/mnt/storage/media`) is what you will use in the next step. It may be different on your pinas setup — use whatever path `showmount` shows you.

### Create the mount point

```bash
sudo mkdir -p /mnt/media
```

### Set up automatic mounting at boot

```bash
sudo nano /etc/fstab
```

Add this line at the bottom, replacing the path with what `showmount` showed you:

```
pinas.local:/mnt/storage/media  /mnt/media  nfs  defaults,nofail,x-systemd.automount,_netdev  0  0
```

The options mean:
- `nofail` — if pinas is unreachable at boot, pimedia still boots instead of hanging
- `x-systemd.automount` — mounts on first access, handles network-not-yet-ready at boot
- `_netdev` — tells the system this requires the network to be up

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

### Mount it now

```bash
sudo mount -a
```

### Verify the mount worked

```bash
df -h /mnt/media
```

You should see pinas's drive size in the output. If the size shown is tiny (like 29 GB), the local SD card mounted instead — double-check the fstab line and re-run `sudo mount -a`.

List the contents to confirm it is the right share:

```bash
ls /mnt/media
```

You should see your existing media folders on pinas.

### Set ownership so von can write to mounted storage

```bash
sudo chown -R von:von /mnt/media 2>/dev/null || true
```

> Note: If pinas controls ownership (common with NFS), this may not fully apply — access is determined by user IDs matching between the two machines. If you get permission errors later, check that the `von` user on pimedia has the same UID as the owner on pinas with `id von`.

---

## 7. Create the Media Directory Structure

If these directories already exist on pinas from previous use, skip this step. If not, create them:

```bash
mkdir -p /mnt/media/Movies
mkdir -p /mnt/media/TV
mkdir -p /mnt/media/Music
mkdir -p /mnt/media/Audiobooks
mkdir -p /mnt/media/YouTube
mkdir -p /mnt/media/Users
mkdir -p /mnt/media/Downloads/Torrents/_staging
```

Create the music requests working directory (local to pimedia, not on pinas):

```bash
mkdir -p /home/von/music-requests/inbox
mkdir -p /home/von/music-requests/status
mkdir -p /home/von/music-requests/done
mkdir -p /home/von/music-requests/failed
mkdir -p /home/von/music-requests/retry
mkdir -p /home/von/music-requests/staging
mkdir -p /home/von/music-requests/uploads
```

### Restoring the music dedup database (if upgrading from v1)

The app uses a SQLite database at `/home/von/music-requests/master_index.sqlite` to track which tracks have already been imported so it does not download duplicates. If you have a previous `master_index.sqlite` from the old install, copy it across now:

```bash
# Run on your Mac — copy old database to pimedia
scp ~/Documents/homelab/music/master_index.sqlite von@pimedia.local:~/music-requests/master_index.sqlite
```

If you are doing a completely fresh start with no previous history, skip this — the app will create a new empty database automatically.

---

## 8. Install System Packages

```bash
sudo apt-get install -y \
  python3 \
  python3-pip \
  python3-venv \
  ffmpeg \
  beets \
  transmission-daemon \
  curl \
  git \
  nfs-common
```

**What each package does:**
- `python3`, `python3-pip`, `python3-venv` — runs the homelab app
- `ffmpeg` — converts audio/video; required by yt-dlp for MP3 extraction
- `beets` — automatically tags and organises music files by artist/album using MusicBrainz
- `transmission-daemon` — the background torrent download engine
- `curl` — for downloading files and scripts
- `nfs-common` — NFS client (already installed in Step 6 but included here for completeness)

---

## 9. Install yt-dlp

The apt package manager version of yt-dlp is always outdated. Stale yt-dlp breaks YouTube downloads silently. Always install via pip:

```bash
sudo pip3 install -U yt-dlp --break-system-packages
```

Verify:

```bash
yt-dlp --version
```

You should see a date-based version number like `2024.12.13`.

Find the install path:

```bash
which yt-dlp
```

This will print `/usr/local/bin/yt-dlp`. Keep this — you will need it in Step 15.

---

## 10. Configure Beets (Music Tagger)

Beets automatically tags your music with correct metadata and organises files into `Artist/Album/Track` folder structure.

```bash
mkdir -p /home/von/.config/beets
nano /home/von/.config/beets/config.yaml
```

Paste in:

```yaml
directory: /mnt/media/Music
library: /home/von/.config/beets/musiclibrary.db

import:
  move: yes
  write: yes
  autotag: yes
  quiet: yes
  timid: no

plugins:
  - fetchart
  - embedart
  - lastgenre
  - scrub

fetchart:
  auto: yes

embedart:
  auto: yes

ui:
  color: yes
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

**What this does:**
- `directory: /mnt/media/Music` — where organised music ends up (on pinas via the NFS mount)
- `library:` — beets' internal database (stored locally on pimedia, not on pinas)
- `import: move: yes` — moves files into the Music folder after tagging instead of copying
- `quiet: yes` — runs non-interactively, needed for the background worker

---

## 11. Install and Configure Transmission

Transmission is the torrent download engine. It runs as a background service.

### Stop the service before editing config

```bash
sudo systemctl stop transmission-daemon
```

### Edit the Transmission config

```bash
sudo nano /etc/transmission-daemon/settings.json
```

Find and change these lines (use `Ctrl+W` to search for each):

| Setting | Change to |
|---|---|
| `"download-dir"` | `"/mnt/media/Downloads/Torrents/_staging"` |
| `"incomplete-dir"` | `"/mnt/media/Downloads/Torrents/_staging"` |
| `"incomplete-dir-enabled"` | `false` |
| `"rpc-whitelist-enabled"` | `false` |
| `"rpc-authentication-required"` | `false` |
| `"umask"` | `2` |

Leave everything else unchanged.

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

### Allow Transmission to write to the NFS-mounted staging directory

Transmission runs as a user called `debian-transmission`. It needs to access the NFS share:

```bash
sudo usermod -aG debian-transmission von
sudo chmod -R 775 /mnt/media/Downloads
```

> If you hit permission errors with Transmission writing to pinas, the most reliable fix is to disable Transmission's own user and have it run as `von` instead. Edit the service:
> ```bash
> sudo nano /etc/systemd/system/transmission-daemon.service.d/override.conf
> ```
> Add:
> ```ini
> [Service]
> User=von
> ```

### Start Transmission

```bash
sudo systemctl start transmission-daemon
sudo systemctl enable transmission-daemon
```

### Verify

```bash
sudo systemctl status transmission-daemon
transmission-remote localhost:9091 -l
```

`No Torrent Selected` or an empty list means it is working.

---

## 12. Install Jellyfin (Media Server)

Jellyfin is the media server for movies, TV, and music. **The homelab app uses Jellyfin for login — you cannot log in without Jellyfin running.**

### Install

```bash
curl -s https://repo.jellyfin.org/install-debuntu.sh | sudo bash
sudo systemctl enable --now jellyfin
```

### First-time setup

Open in your browser:

```
http://pimedia.local:8096
```

Follow the setup wizard:

1. **Language** — select your language, click **Next**
2. **Create account** — choose a username and strong password. **This is the username and password you will use to log into the homelab app.** Write it down.
3. **Set up media libraries** — click **Add Media Library** for each:
   - Type: **Movies** → folder: `/mnt/media/Movies`
   - Type: **TV Shows** → folder: `/mnt/media/TV`
   - Type: **Music** → folder: `/mnt/media/Music`
   - Click **Next**
4. **Metadata language** — leave as default, **Next**
5. **Remote access** — leave defaults, **Next**
6. **Finish**

Log in with the account you just created.

### Get the Jellyfin API key

The homelab app needs this to trigger library scans and fetch now-playing info.

1. In Jellyfin: hamburger menu (top left) → **Dashboard**
2. Left sidebar → **API Keys**
3. Click **+**
4. Name it `homelab`, click **OK**
5. Copy the long string that appears. Save it — you need it in Step 15.

---

## 13. Install Navidrome (Music Server)

Navidrome streams your music library like a personal Spotify. The homelab app can create playlists in Navidrome after importing music.

### Download Navidrome

Go to https://github.com/navidrome/navidrome/releases and find the latest `_linux_arm64.tar.gz` file. Replace the version number in the command below with the latest:

```bash
mkdir -p /home/von/navidrome
cd /home/von/navidrome
wget https://github.com/navidrome/navidrome/releases/download/v0.53.3/navidrome_0.53.3_linux_arm64.tar.gz
tar -xzf navidrome_0.53.3_linux_arm64.tar.gz
rm navidrome_0.53.3_linux_arm64.tar.gz
chmod +x navidrome
```

### Create the config

```bash
mkdir -p /home/von/navidrome/data
nano /home/von/navidrome/navidrome.toml
```

Paste in:

```toml
MusicFolder = "/mnt/media/Music"
DataFolder   = "/home/von/navidrome/data"
Port         = 4533
LogLevel     = "info"
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

### Create the systemd service

```bash
sudo nano /etc/systemd/system/navidrome.service
```

Paste in:

```ini
[Unit]
Description=Navidrome Music Server
After=network.target

[Service]
User=von
WorkingDirectory=/home/von/navidrome
ExecStart=/home/von/navidrome/navidrome --configfile /home/von/navidrome/navidrome.toml
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now navidrome
```

### First-time setup

Open in your browser:

```
http://pimedia.local:4533
```

Navidrome asks you to create an admin account on first visit. Create one and remember the credentials — you will enter them in the homelab app's Settings tab to link the account.

---

## 14. Deploy the Homelab App

The app code lives in `v2/` in this repository. Copy it to pimedia and install its Python dependencies.

### Create the app directory on pimedia

```bash
mkdir -p /home/von/homelab-app
```

### Copy files from your Mac to pimedia

Open a **new terminal on your Mac** (not on pimedia) and run:

```bash
# Copy the backend
rsync -avz --exclude '.venv/' --exclude '__pycache__/' --exclude '*.pyc' \
  ~/Documents/homelab/v2/backend/ von@pimedia.local:~/homelab-app/

# Copy the frontend
rsync -avz \
  ~/Documents/homelab/v2/frontend/ von@pimedia.local:~/homelab-app/frontend/
```

Wait for each command to finish before running the next. You will see a list of files as they transfer.

### Back on pimedia — create the Python virtual environment

```bash
cd /home/von/homelab-app
python3 -m venv .venv
```

### Install Python dependencies

```bash
.venv/bin/pip install -r requirements.txt
```

Takes 1–3 minutes. When done, verify:

```bash
.venv/bin/python -c "import fastapi, uvicorn, httpx, pydantic_settings; print('All packages OK')"
```

You should see `All packages OK`.

---

## 15. Generate Secrets and Set Environment Variables

The app needs secret keys that only your server knows. Generate them on pimedia:

```bash
# JWT_SECRET — signs login tokens (64 hex characters)
python3 -c "import secrets; print(secrets.token_hex(32))"
```

Copy the output. It looks like: `a3f8c2d1e4b57890...` (64 characters)

```bash
# TORRENT_API_KEY — protects the torrent API (32 hex characters)
python3 -c "import secrets; print(secrets.token_hex(16))"
```

Copy this output too.

### Open the systemd environment file

```bash
sudo systemctl edit torrent-api-py.service --force
```

This opens a blank file. Paste the following, filling in your actual values:

```ini
[Service]
Environment="JWT_SECRET=PASTE_YOUR_64_CHAR_JWT_SECRET_HERE"
Environment="TORRENT_API_KEY=PASTE_YOUR_32_CHAR_API_KEY_HERE"
Environment="JELLYFIN_URL=http://localhost:8096"
Environment="JELLYFIN_API_KEY=PASTE_YOUR_JELLYFIN_API_KEY_HERE"
Environment="NAVIDROME_URL=http://localhost:4533"
Environment="NAVIDROME_ADMIN_USERNAME=admin"
Environment="NAVIDROME_ADMIN_PASSWORD=PASTE_DEDICATED_NAVIDROME_ADMIN_PASSWORD_HERE"
Environment="CORS_ORIGINS=http://pimedia.local:8009"
```

Optional — add Audiobookshelf so audiobook torrent moves trigger a library scan. Use the URL that PiMedia can reach; include a base path if your reverse proxy uses one, for example `http://pinas.local:13378/audiobookshelf`:

```ini
Environment="AUDIOBOOKSHELF_URL=http://pinas.local:13378/audiobookshelf"
Environment="AUDIOBOOKSHELF_API_TOKEN=PASTE_YOUR_AUDIOBOOKSHELF_API_TOKEN_HERE"
Environment="AUDIOBOOKSHELF_LIBRARY_ID=PASTE_YOUR_AUDIOBOOKS_LIBRARY_ID_HERE"
```

Optional — add TMDB for movie/TV metadata when moving torrents (free key at https://www.themoviedb.org/settings/api):

```ini
Environment="TMDB_API_KEY=PASTE_YOUR_TMDB_KEY_HERE"
```

Optional — add Google Books as a second cover-art source for book/audiobook
recommendations and imported Goodreads lists:

```ini
Environment="GOOGLE_BOOKS_API_KEY=PASTE_YOUR_GOOGLE_BOOKS_KEY_HERE"
```

Optional — **Send to Kindle** (email delivery). Use an app password, never the account password:

```ini
Environment="KINDLE_SMTP_HOST=smtp.gmail.com"
Environment="KINDLE_SMTP_PORT=587"
Environment="KINDLE_SMTP_USER=homelab.sender@gmail.com"
Environment="KINDLE_SMTP_PASS=PASTE_YOUR_APP_PASSWORD_HERE"
Environment="KINDLE_SENDER_EMAIL=homelab.sender@gmail.com"
```

Optional — **Send to Kobo** (browser receiver). No Kobo account, Kobo email
address, or third-party public relay is required. Personal Kobos can open the
LAN `/kobo` receiver page and pair once. Remote friends need a public HTTPS
receiver URL so their Kobo can reach PiMedia from outside your home network:

```ini
Environment="KOBO_TRANSFER_TTL_SECONDS=1800"
Environment="KOBO_RECEIVER_CODE_TTL_SECONDS=1800"
Environment="KOBO_FRIEND_LINK_TTL_SECONDS=1800"
Environment="KOBO_MAX_TRANSFER_BYTES=209715200"
Environment="KOBO_PUBLIC_BASE_URL=https://kobo.example.com"
# Optional: real EPUB -> KEPUB conversion. Leave blank to auto-detect on PATH.
Environment="KEPUBIFY_PATH="
```

Recommended free remote setup: use **Tailscale Funnel** with the generated
`https://<node>.<tailnet>.ts.net` URL as `KOBO_PUBLIC_BASE_URL`. PiMedia treats
that configured hostname as a Kobo-only public surface: requests for `/kobo...`
are allowed, while `/api`, `/settings`, `/files`, `/music`, and the rest of the
app return `404` on the public hostname. After enabling Funnel, verify:

```bash
curl -I https://your-pi.your-tailnet.ts.net/kobo
curl -I https://your-pi.your-tailnet.ts.net/api/v1/auth/me
```

The first should return the Kobo receiver page; the second should return `404`.

Optional — enable the interactive API docs at `/docs`:

```ini
Environment="ENABLE_DOCS=1"
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

### What each variable does

| Variable | Required | Description |
|---|---|---|
| `JWT_SECRET` | **Yes** | Signs login tokens. Must be secret and random. Changing it logs everyone out. |
| `TORRENT_API_KEY` | **Yes** | Protects torrent API endpoints. Required in service-to-service calls. |
| `JELLYFIN_URL` | **Yes** | Where Jellyfin runs. Login will not work without this. |
| `JELLYFIN_API_KEY` | **Yes** | API key from Jellyfin. Used for library scans and media info. |
| `NAVIDROME_URL` | No | Enables music widgets and is the base URL for optional admin automation. |
| `NAVIDROME_ADMIN_USERNAME` / `_PASSWORD` | No | Dedicated Navidrome admin credential used server-side for user lifecycle automation when the installed native API is compatible. |
| `IMMICH_URL` | No | Optional Immich base URL shown on the Settings health page. |
| `MUSIC_RECOMMENDATIONS_ENABLED` | No | Enables the Music Recommendations page. Defaults to enabled. |
| `MUSIC_RECOMMENDATIONS_TTL_SECONDS` | No | Per-user recommendation cache TTL. Defaults to 1800 seconds. |
| `MUSIC_RECOMMENDATION_PROVIDER` | No | Optional external discovery provider. Set to `lastfm` to use Last.fm. Blank keeps local-library recommendations working without external discovery. |
| `MUSIC_PREVIEW_AUTO_SEARCH_ENABLED` | No | Enables background YouTube preview matching for track recommendations. Defaults to enabled. |
| `MUSIC_PREVIEW_SEARCH_CONCURRENCY` | No | Maximum concurrent background preview searches. Defaults to 2. |
| `MUSIC_PREVIEW_CACHE_TTL_SECONDS` | No | TTL for successful cached preview matches. Defaults to 30 days. |
| `MUSIC_PREVIEW_NEGATIVE_CACHE_TTL_SECONDS` | No | TTL for no-match/failed preview cache entries. Defaults to 1 day. |
| `LASTFM_API_KEY` | No | Optional Last.fm API key for external Discover and Add recommendations. |
| `LISTENBRAINZ_TOKEN` | No | Reserved for a future ListenBrainz recommendation provider. |
| `AUDIOBOOKSHELF_URL` | No | Audiobookshelf server URL. Include `/audiobookshelf` if that is the deployed base path. |
| `AUDIOBOOKSHELF_API_TOKEN` | No | API token used server-side to request Audiobookshelf scans. |
| `AUDIOBOOKSHELF_LIBRARY_ID` | No | Audiobookshelf library ID for `/mnt/media/Audiobooks`. |
| `CORS_ORIGINS` | No | Which origins can call the API. Default `*` allows all. |
| `TMDB_API_KEY` | No | Movie and TV metadata for the torrent Review & Move workflow. |
| `GOOGLE_BOOKS_API_KEY` | No | Optional fallback cover-art source for Books, Audiobooks and Goodreads imports. |
| `KINDLE_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` | No | Shared SMTP sender for Send to Kindle. Use an app password. |
| `KINDLE_SENDER_EMAIL` | No | The address users approve in Amazon's Personal Document Settings. |
| `KOBO_TRANSFER_TTL_SECONDS` | No | How long a sent Kobo book stays available to the paired receiver. |
| `KOBO_RECEIVER_CODE_TTL_SECONDS` | No | How long an unpaired receiver code/session remains valid. |
| `KOBO_FRIEND_LINK_TTL_SECONDS` | No | How long a one-time remote friend Kobo link remains valid. |
| `KOBO_PUBLIC_BASE_URL` | No | Public HTTPS base URL used for remote Kobo friend links. Blank means LAN-only Kobo pairing. |
| `KOBO_MAX_TRANSFER_BYTES` | No | Maximum file size published to the Kobo receiver. |
| `KEPUBIFY_PATH` | No | Optional path/name for real `kepubify`; empty means auto-detect on `PATH`. |
| `ENABLE_DOCS` | No | Set to `1` to enable the Swagger UI at `/docs`. |

---

## E-Readers & User Management

### Settings → Users (admins only)
Admin endpoints perform a **live Jellyfin administrator check** on every request
(`/api/v1/admin/*` returns `403` for non-admins) — hiding the tab in the UI is
not the security boundary. Mutations are rate-limited and secrets are recursively
scrubbed from every response.

Service capability matrix:

| Service | List | Create | Password | Disable | Delete | Notes |
|---|---|---|---|---|---|---|
| Jellyfin | ✅ | ✅ | ✅ | ✅ | ✅ | Primary identity. |
| Audiobookshelf | ✅ | ✅ | ✅ | ✅ | ✅ | When `AUDIOBOOKSHELF_*` is configured. |
| Navidrome | ✅* | ✅* | ✅* | ❌ | ✅* | `*` when `NAVIDROME_ADMIN_USERNAME` / `_PASSWORD` are configured. Navidrome has no disable flag. |

**Navidrome automation:** playback/status integrations still use the Subsonic
API, but user lifecycle operations (create / change password / role / delete)
use a dedicated server-side Navidrome admin credential when configured. The
native web API authenticates with the JWT from `/auth/login` sent in the
`X-ND-Authorization` header (Navidrome copies it over `Authorization`); PiMedia
sends both. Navidrome's user model has **no enabled/disabled flag**, so
"disable user" is intentionally a no-op there (reported as not-supported, not a
failure) — remove the account instead. PiMedia validates the native admin API
at runtime and reports partial failures per service: if the installed Navidrome
version does not expose a compatible user endpoint, only Navidrome actions are
marked unavailable; Jellyfin and Audiobookshelf continue to work. Without admin
credentials, PiMedia shows compact linked/not-linked badges based on each
user's Music credentials.

### Settings → E-Readers
Replaces the old "Reading Destinations" tab. Kindle remains the original
email-address workflow; Kobo uses a separate browser receiver. Legacy
single-Kindle settings and Kindle addresses temporarily stored in the removed
`reading_destinations.json` model are imported idempotently back into
`kindle.json`.

**Send to Kindle** — email delivery via the shared SMTP sender. Users paste their
`@kindle.com` address and approve `KINDLE_SENDER_EMAIL` once in Amazon → Manage
Your Content and Devices → Preferences → Personal Document Settings. PDFs are sent
with subject `Convert` so Amazon reflows them. 50 MB/file limit.

**Send to Kobo** — native PiMedia receiver inspired by the MIT-licensed
Send2Ereader project (https://github.com/daniel-j/send2ereader), implemented in
FastAPI without using the public service.

Personal Kobo flow:

1. On the Kobo, open **More → Beta Features → Web Browser**.
2. Browse to the LAN receiver URL shown in **Settings → E-Readers**.
3. The receiver page creates a high-entropy session and displays a short code.
4. In PiMedia, open **Settings → E-Readers → Pair Kobo**, enter the code, and
   give the device a friendly name.
5. PiMedia stores only safe device metadata plus a persistent receiver token
   cookie on the Kobo. Receiver secrets are never listed in API responses.
6. Search a book and choose **Send to Kobo**. If the receiver is online, the
   book appears immediately on `/kobo`; otherwise queued/torrent delivery holds
   the transfer until the TTL expires.
7. Tap the download link on the Kobo. PiMedia records the observable download
   and removes temporary converted files after expiry/download cleanup.

Remote friend flow:

1. Configure `KOBO_PUBLIC_BASE_URL` to a stable HTTPS receiver URL. The
   recommended free option is Tailscale Funnel; PiMedia route-limits the
   configured public hostname to Kobo receiver paths only.
2. In Books choose **Send to Kobo → Create friend link**.
3. PiMedia creates a short-lived, high-entropy one-time URL plus a short
   reference code and copyable instructions.
4. Send that URL to the recipient. They open it in the Kobo browser and tap
   **Download**. The link expires and can be revoked.

Kobo delivery does not use email and does not upload to Dropbox or Google Drive.
Optional KEPUB conversion is only advertised when a real `kepubify` executable
is configured or found on `PATH`; PiMedia never renames EPUB files to fake KEPUB.

### Books delivery workflow
Every search result keeps its **Download** button. Kindle and Kobo stay separate:
**Send to Kindle** shows the existing Kindle menu (`Send to all Kindles` plus
individual addresses), and **Send to Kobo** shows paired Kobo receivers plus
one-time friend-link delivery when `KOBO_PUBLIC_BASE_URL` is configured. Queued
PirateBay ebooks store the selected Kindle email/all flag and selected paired
Kobo device IDs, then auto-deliver after the download is validated and moved
into Books. One-time friend links are created after a direct book file exists.

### File formats
Kindle uses the existing SMTP attachment whitelist. Kobo accepts EPUB/PDF/other
downloadable book files through the browser receiver. KEPUB is optional and only
available when `kepubify` is installed/configured; the original EPUB is preserved
and conversion failures are reported instead of silently falling back.

### Rollback
The change ships as a single commit on top of a tagged baseline; see the project
notes for the exact `git revert` / baseline hash.

---

## 16. Create the systemd Service

```bash
sudo nano /etc/systemd/system/torrent-api-py.service
```

Paste in:

```ini
[Unit]
Description=Homelab FastAPI App
After=network.target jellyfin.service

[Service]
User=von
WorkingDirectory=/home/von/homelab-app
ExecStart=/home/von/homelab-app/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8009
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`.

```bash
sudo systemctl daemon-reload
sudo systemctl enable torrent-api-py.service
sudo systemctl start torrent-api-py.service
```

### Check it started

```bash
sudo systemctl status torrent-api-py.service
```

Should show `active (running)` in green.

### Watch the startup logs

```bash
sudo journalctl -u torrent-api-py.service -f
```

Expected output:

```
INFO  main: Homelab starting — docs=False
INFO  uvicorn: Application startup complete.
INFO  uvicorn: Uvicorn running on http://0.0.0.0:8009
```

Press `Ctrl+C` to stop following.

---

## 17. First Login and Verification

### Open the app

```
http://pimedia.local:8009
```

### Log in

Enter your **Jellyfin username and password** from Step 12. These are not stored by the homelab app — it checks them against Jellyfin directly every time.

### Verify each section works

**Torrent tab** — search for `ubuntu`, results should appear. Click Download, switch to Queue tab, the download should appear there.

**Queue tab** — updates every 5 seconds automatically. You should see the test torrent.

**Music tab → Search** — search for a song, YouTube results should appear.

**Files tab** — your media directories from pinas should be listed.

**Settings → Health** — Transmission, Jellyfin, and Navidrome should all show green.

**Settings → Storage** — your pinas drive usage should appear.

### Link your Navidrome account

Settings tab → **Navidrome** in the left sidebar:

- Navidrome URL: `http://localhost:4533`
- Username and password: the Navidrome account from Step 13
- Click **Link Account**

After linking, completed music imports will create playlists in Navidrome automatically.

---

## 18. Accessing Everything

| Service | URL | Port |
|---|---|---|
| Homelab app | `http://pimedia.local:8009` | 8009 |
| Jellyfin | `http://pimedia.local:8096` | 8096 |
| Navidrome | `http://pimedia.local:4533` | 4533 |
| Transmission web UI | `http://pimedia.local:9091` | 9091 |

### Keep yt-dlp up to date (run monthly)

YouTube frequently changes in ways that break yt-dlp downloads:

```bash
sudo pip3 install -U yt-dlp --break-system-packages
```

### Redeploy app updates from your Mac

```bash
rsync -avz --exclude '.venv/' --exclude '__pycache__/' --exclude '*.pyc' \
  ~/Documents/homelab/v2/backend/ von@pimedia.local:~/homelab-app/

rsync -avz \
  ~/Documents/homelab/v2/frontend/ von@pimedia.local:~/homelab-app/frontend/

ssh von@pimedia.local "sudo systemctl restart torrent-api-py.service"
```

---

## 19. Troubleshooting

### App won't start — shows "failed" in systemctl status

```bash
sudo journalctl -u torrent-api-py.service -n 50
```

**`ModuleNotFoundError`** — missing Python package:
```bash
cd /home/von/homelab-app && .venv/bin/pip install -r requirements.txt
```

**`JWT_SECRET` not set** — check the environment override:
```bash
sudo systemctl cat torrent-api-py.service | grep Environment
```
If you see no `Environment=` lines, run `sudo systemctl edit torrent-api-py.service` again.

**Port 8009 already in use:**
```bash
sudo ss -tlnp | grep 8009
```

---

### Login fails — "Jellyfin is not configured"

Jellyfin URL is missing or wrong. Verify:
```bash
sudo systemctl show torrent-api-py.service | grep JELLYFIN_URL
curl -s http://localhost:8096/System/Info/Public
```

---

### Login fails — "Invalid username or password"

Try logging into `http://pimedia.local:8096` directly first. If that works, the homelab app's Jellyfin URL setting is likely wrong.

---

### NFS mount not working after reboot

```bash
sudo mount -a
df -h /mnt/media
```

If pinas is unreachable, check it is powered on and reachable:
```bash
ping pinas.local
showmount -e pinas.local
```

---

### Transmission cannot write to /mnt/media

Check that pinas is mounted:
```bash
ls /mnt/media/Downloads/Torrents/
```

If the directory is empty or missing, the NFS mount dropped. Run `sudo mount -a` to remount.

If mounted but still getting permission errors, run Transmission as `von`:
```bash
sudo mkdir -p /etc/systemd/system/transmission-daemon.service.d/
sudo nano /etc/systemd/system/transmission-daemon.service.d/override.conf
```
Add:
```ini
[Service]
User=von
```
Then:
```bash
sudo systemctl daemon-reload && sudo systemctl restart transmission-daemon
```

---

### Music downloads fail

Test yt-dlp independently:
```bash
yt-dlp --version
yt-dlp -x --audio-format mp3 "https://www.youtube.com/watch?v=dQw4w9WgXcQ" -o /tmp/test.mp3
```

If this fails, update yt-dlp:
```bash
sudo pip3 install -U yt-dlp --break-system-packages
```

---

### Check all services at once

```bash
sudo systemctl status torrent-api-py transmission-daemon jellyfin navidrome
```

All four should show `active (running)`.
