# AGENTS.md: Atrium (homelab-app)

The public app name is **Atrium** (formerly PiMedia). Branding, icon export and preserved compatibility identifiers are documented in `docs/brand/README.md`. Docker hosts/services, API headers, storage keys and the Homeport native wrapper retain their existing names.

Guide for any coding agent (Codex, ChatGPT, Claude, Copilot, ...) picking up this repo.
Read this first, then `CLAUDE.md` (older, Pi-focused, but its env var, auth, security and
Books/OceanofPDF notes are still accurate).

## Shared memory: the Obsidian vault
The owner keeps an Obsidian vault at `~/Documents/V0NOG` on their MacBook as the memory for
every AI agent. If you can reach the Mac, read in this order before touching code:
1. `00 Start Here (AI).md`
2. `Index.md`
3. `Projects/Homelab.md` (this repo: architecture, commands, gotchas, dated log)
4. `Code/_Index.md` → `Code/homelab/_Symbols.md` / `_Routes.md` to find a function or route
   with file and line numbers before you grep.

When you change something a future agent should know, add a dated line under `## Log` in
`Projects/Homelab.md` and one line in `Agent Log.md`. **Never write secret values into the
vault** (variable names are fine). If you can't reach the vault, ask the owner to paste the note.

## What this is
PiMedia: a self-hosted family media hub. One Alpine.js PWA (no build step) on a FastAPI
backend. Users sign in with their Jellyfin account, then search and download torrents, request
music (yt-dlp/Soulseek → Beets → Navidrome), read manga, find books and send them to
Kindle/Kobo, manage files, and see service health. The Android app **Homeport** (`mobile/`) is
a Capacitor shell around the same web app.

```
frontend/index.html + js/views/*.js (Alpine stores) ── fetch() in js/api.js, SSE /events/stream
backend/app/main.py (FastAPI factory, lifespan starts pollers and workers)
  routers/   auth, torrents, music, books, manga, files, youtube, lists, activity,
             events, admin, services, setup, env_settings
  services/  torrent/ music/ media/ books/ manga/ files/ net_safety.py client_ip.py
  config.py  every setting comes from env vars (pydantic-settings) + admin overrides
```

## Where it runs
- **Main deployment: the owner's MacBook (Docker Desktop)**, `ops/mac/docker-compose.yml`.
  PiMedia http://192.168.1.224:8009 (LAN), Jellyfin :8097, Navidrome :4534,
  Audiobookshelf :13379, Immich :2283, Transmission 127.0.0.1:9091 (Mac only), Caddy on :80
  with `.local` names. Ports are shifted on purpose: piTv's test containers use the default
  8096/4533/13378. Don't stop either set. Media lives in `~/HomeLabData`, old library in
  `~/octo-test`. Secrets are in `ops/mac/.env` (gitignored, names in `ops/mac/env.example`).
- **Published image:** `ghcr.io/v0nog/pimedia` (amd64+arm64, public), built by
  `.github/workflows/publish-image.yml` for deliberate releases. It reuses passing checks for
  the exact commit, builds the signed Homeport APK, and serves it at `/downloads/homeport.apk`.
- **Self-host installer:** `ops/install/` (one command, then a first-run wizard using an
  8-char setup code from `docker logs pimedia`, valid 24h).
- Older targets: Raspberry Pi `pimedia.local` (`ops/pimedia/`, see `CLAUDE.md`) and Dad's
  server (`ops/dad/`, promoted by `publish-image.yml` on a current-main release).

## Deploying a change (important)
Merging a PR does **not** redeploy anything. On the Mac:
```sh
cd ~/Documents/homelab
git checkout main && git pull origin main
docker compose --env-file ops/mac/.env -f ops/mac/docker-compose.yml up -d --build pimedia
```
Code is copied into the image, so a rebuild is required for any backend or frontend change.
The Mac checkout must stay on `main`. Local builds don't include the APK: copy
`homeport.apk` from the published image into `frontend/downloads/` (gitignored) after rebuilds.
Run compose and gh commands one at a time, not chained with `&&`, so the Mac's
permission allowlist matches them.

## Run and test
- Backend tests: `python3 -m venv .venv && . .venv/bin/activate && pip install -r backend/requirements-dev.txt && python -m pytest backend/tests`.
  Cloud containers have no DNS; `backend/tests/conftest.py` fakes resolution through
  `net_safety._resolve`. `test_empty_book_recommendations_are_not_cached` is a known
  pre-existing failure.
- Offline demo with fake data: `python3 demo/server.py --port 8010` (or `./demo/start.sh`).
  Good for Playwright screenshots of UI changes.
- E2E: `npm install && PIMEDIA_BASE_URL=http://127.0.0.1:8009 npm run test:e2e`
  (`tests/e2e/pimedia-smoke.spec.js` is stale and fails at login).
- `/health` returns `{"status":"ok","app":"pimedia"}`; Homeport probes it.

## Conventions and gotchas
- **Frontend cache bumps on every asset change:** bump the asset's `?v=` in
  `frontend/index.html`, `CACHE_NAME` in `frontend/sw.js` and `PIMEDIA_ASSET_VERSION`. The
  backend tests pin these strings (`test_mobile_settings_and_music_mock.py`,
  `test_torrents_desktop_music_queue_reader_sso.py`); update them in the same commit.
  Otherwise the service worker keeps serving old files.
- **Glass UI is the only UI.** `frontend/css/glass.css`, `glass-pages.css`, and
  `glass-sweep.css` (generated by `tools/build_glass_sweep.py` from `app.css`; re-run it after
  editing `app.css`). Sweep selectors are wrapped in `:where()` so state rules still win.
  Restyle a page's popovers, sheets and readers along with the page, and check spacing at
  1440, 1100, 900 and 390 px wide. Buttons must never touch card edges.
- **Security:** every outbound URL fetch goes through `services/net_safety.py` (SSRF guard).
  Non-admins may only write inside their own files root. Service URLs and binary paths are
  setup-only (`ENV_OVERRIDE_LOCKED` in `config.py`). Never hardcode secrets; Navidrome uses
  token auth, never plaintext passwords in URLs.
- Manga: per-source search is capped at 7s (`registry.py`) and must stay under the
  frontend's 9s/14s timeouts. HiveToons only lists the newest ~25 chapters;
  `_fill_chapter_gaps` fills the rest. Any `/og-image/` URL is not a cover.
- Settings → Environment (admin) writes overrides to
  `<APP_USER_DATA_DIR>/_system/env_overrides.json`.
- Homeport: id `com.v0nog.homeport`, Capacitor 8.5.3, minSdk 26. Signing uses the
  `HOMEPORT_*` GitHub secrets; the key lives only in `~/homeport-signing` on the Mac. Never
  print or commit it. The Atrium iPhone preview is in `mobile/ios/`; see its README for Xcode and device setup.
- Branches: `claude/<topic>` per PR, PRs into `main`. Agents can't delete branches; leave
  that to the owner.

## Open work (as of 2026-10-30)
- PR #10 (`claude/project-thread-rr2nju`): manga reader remembers reading position and
  control visibility. Open.
- Bump `actions/upload-artifact` / `download-artifact` to v5+ (Node 20 deprecation).
- Settings → Storage "By category" shows stale cached numbers.
- CSV playlist import downloads before review; desktop song "•••" plays instead of opening
  the menu, and "Remove from library" never shows.
- Test Homeport on a real Android phone (Settings → Phone apps QR).

## Related repo
`V0NOG/pios` (piTv, the TV front end) talks to this app's `/api/v1/torrents/*` and
`/api/v1/music/*` routes. See its `AGENTS.md`.
