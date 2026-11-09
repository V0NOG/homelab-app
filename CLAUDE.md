# Homelab Project

## Overview
FastAPI homelab app: torrent search (apibay + 1337x + Nyaa), music requests (yt-dlp), file manager, YouTube → Jellyfin.
Single unified Alpine.js UI with Jellyfin JWT auth. Runs on Raspberry Pi at pimedia.local.

Clean rebuild — Pi reflashed from scratch, clean-slate deployment.

## Key Commands
The Pi now runs the app as a **Docker container** (`pimedia-homelab`), NOT systemd.
The code is baked into the image (Dockerfile `COPY backend /app/backend`), so a
sync alone changes nothing — you must rebuild + recreate the container.

Sync backend to Pi (note: target is `backend/`, the Docker build context — NOT
the old flat `~/homelab-app/`):
  rsync -avz --exclude '.venv/' --exclude '__pycache__/' --exclude '*.pyc' \
    ~/Documents/homelab/backend/ von@pimedia.local:~/homelab-app/backend/

Sync frontend to Pi:
  rsync -avz ~/Documents/homelab/frontend/ von@pimedia.local:~/homelab-app/frontend/

Rebuild + recreate the container (this is what actually deploys a change):
  ssh von@pimedia.local "cd ~/homelab-app && \
    docker compose -f ops/pimedia/docker-compose.yml up -d --build"

Verify a change is really being served (check code INSIDE the running container):
  ssh von@pimedia.local "docker exec pimedia-homelab grep -n <pattern> /app/backend/..."

Logs:
  ssh von@pimedia.local "docker logs -f pimedia-homelab"

Syntax check:
  python3 -c "import ast,os; [ast.parse(open(os.path.join(r,f)).read()) for r,ds,fs in os.walk('backend') for f in fs if f.endswith('.py')]"

## Deployment (Docker)
- Pi user: von, container: `pimedia-homelab`, port 8009
- Compose: `~/homelab-app/ops/pimedia/docker-compose.yml` (build context `../..`,
  Dockerfile `ops/pimedia/Dockerfile`). `network_mode: host` so localhost
  service URLs (Jellyfin/Transmission/Navidrome/slskd) keep working.
- Code is COPYed into the image — a rebuild (`up -d --build`) is required for
  any backend/frontend change to take effect. Syncing files alone does nothing.
- In-container path: `/app/backend`, `/app/frontend`.
- The old systemd `torrent-api-py.service` is retired (stopped + disabled). Do
  NOT restart it — it will crash-loop trying to bind 8009 that Docker owns.

## Env vars (Docker)
Loaded from `~/homelab-app/.env.docker` on the Pi (compose `env_file`).
`ops/pimedia/export-systemd-env.sh` seeded it from the old systemd env; edit
`.env.docker` directly now, then `up -d` to apply. Same variable names as below.
Required:
  Environment="JWT_SECRET=<generate: python3 -c 'import secrets; print(secrets.token_hex(32))'>"
  Environment="TORRENT_API_KEY=<generate: python3 -c 'import secrets; print(secrets.token_hex(16))'>"
Optional:
  Environment="JELLYFIN_URL=http://localhost:8096"
  Environment="JELLYFIN_API_KEY=<from Jellyfin dashboard → API Keys>"
  Environment="NAVIDROME_URL=http://localhost:4533"
  Environment="NAVIDROME_ADMIN_USERNAME=admin"
  Environment="NAVIDROME_ADMIN_PASSWORD=<dedicated Navidrome admin password>"
  Environment="TMDB_API_KEY=<from themoviedb.org>"
  Environment="CORS_ORIGINS=http://pimedia.local:8009"
  Environment="ENABLE_DOCS=1"   # enables /docs (disabled by default)
Send to Kindle (optional — required to enable the Books → Kindle feature):
  Environment="KINDLE_SMTP_HOST=smtp.gmail.com"
  Environment="KINDLE_SMTP_PORT=587"          # 587 = STARTTLS, 465 = SMTPS
  Environment="KINDLE_SMTP_USER=homelab.sender@gmail.com"
  Environment="KINDLE_SMTP_PASS=<app password — NOT the account password>"
  Environment="KINDLE_SENDER_EMAIL=homelab.sender@gmail.com"  # what users approve at Amazon
Kobo remote friend delivery (optional):
  Environment="KOBO_PUBLIC_BASE_URL=https://kobo.example.com"
  Environment="KOBO_FRIEND_LINK_TTL_SECONDS=1800"

## Auth
- Primary: Jellyfin JWT (Authorization: Bearer <token>)
- API key header: X-API-Key or Authorization: Bearer for service-to-service routes
- Navidrome creds: stored per-user at <user_data_dir>/<jellyfin_id>/navidrome.json
- Token auth (MD5+salt) for Navidrome — never plaintext passwords in URLs
- Kindle address: stored per-user at <user_data_dir>/<jellyfin_id>/kindle.json (the SMTP sender is admin-configured via env vars, NOT per-user)

## Structure
```
homelab/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI factory + lifespan (torrent poller, music worker, Jellyfin cache)
│   │   ├── config.py            # pydantic-settings: all env vars in one place
│   │   ├── auth/                # JWT, Jellyfin auth, FastAPI deps, Navidrome store
│   │   ├── models/              # Pydantic models (auth, torrent, music)
│   │   ├── routers/             # auth, torrents, files, music, youtube, services
│   │   └── services/
│   │       ├── torrent/         # sources (piratebay, 1337x, nyaa), queue, transmission
│   │       ├── media/           # jellyfin, navidrome, tmdb clients
│   │       ├── music/           # worker, ytdlp, queue, dedup, track_identity
│   │       └── files/           # path-safe file manager
│   ├── scripts/                 # utility scripts (csv_to_m3u, spotify tools)
│   └── requirements.txt
├── frontend/
│   ├── index.html               # Alpine.js single-page app
│   ├── css/app.css              # Apple glass aesthetic, dark/light CSS vars
│   └── js/
│       ├── api.js               # All fetch() calls to backend
│       ├── app.js               # Alpine.store: auth, tabs, toasts, queue polling
│       └── views/               # torrents.js, queue.js, music.js, files.js, services.js
├── README.md
└── CLAUDE.md
```

## DO NOT
- Run local boot tests (ARM venv won't work on Mac)
- Install pip packages locally
- Hardcode secrets — all sensitive values are env vars
- Use plaintext Navidrome passwords in URLs (token auth only)

## Frontend
- Alpine.js via CDN, no build step
- Apple glass aesthetic, dark/light theme toggle
- CSS vars in frontend/css/app.css
- Each tab is an Alpine component in frontend/js/views/

## Security notes
- Login rate limited: 10 attempts per 5 min per IP
- OpenAPI docs disabled by default (ENABLE_DOCS=1 to enable)
- Path traversal protection in file manager (Path.resolve() + startswith check)
- Regular users only see their own media folder; admins see all roots

## Books / OceanofPDF integration (caveats for future AIs)
Located in `backend/app/services/books/oceanofpdf.py`. PirateBay is the other
ebook source — search lives in the existing torrent flow. The Books router
also falls back to matching public-domain editions from Project Gutenberg.

- **Cloudflare bypass via `curl_cffi`, NOT `cloudscraper`** — oceanofpdf.com
  serves Cloudflare Turnstile (interactive captcha). `cloudscraper` spoofs
  HTTP headers but not the TLS handshake and gets 403'd on Turnstile — we
  tried it first and it failed on the Pi even when the cloudscraper version
  was current. `curl_cffi` impersonates a real Chrome TLS+HTTP/2
  fingerprint, which usually causes Cloudflare to skip Turnstile entirely.
  Do not switch back to cloudscraper or plain `requests`/`httpx` here.
- **Impersonation profile**: `chrome`, using the current profile bundled with
  the pinned curl_cffi release. `OCEANOFPDF_IMPERSONATE` overrides it. Let
  curl_cffi supply its matching User-Agent and client hints. A correct profile
  can still receive a Cloudflare challenge.
- **`curl_cffi` is sync** — wrapped via `asyncio.to_thread`. Per-thread
  Sessions are cached in `threading.local()`. Note: `curl_cffi.Response`
  does NOT support the `with` context manager — always use try/finally +
  `r.close()` for streamed responses.
- **Download flow is a 3-hop POST chain** —
  `oceanofpdf.com/Fetching_Resource.php` → an auto-submitting form on
  `editingfree.com` → another on `dscz.online` → the response body contains
  a signed `https://fs<N>.oceanofpdf.com/...?md5=...&expires=...` URL.
  `_follow_form_chain()` walks this with a hop cap. The intermediate domains
  look sketchy but are part of OceanofPDF's own ad-revenue redirect; we
  never render content from them, only post-and-parse.
- **The download HOST is locked to `fs<N>.oceanofpdf.com`** by `_CDN_HOST_RE`
  before we stream the file. Do not relax this — it's the only thing
  preventing arbitrary URL fetches via the chain.
- **Detail-page URL pattern** — book pages live under
  `https://oceanofpdf.com/authors/<author-slug>/<book-slug>/`. The router
  enforces `oceanofpdf.com` host + `/authors/` in path before calling into
  the service. If OceanofPDF changes URL structure, update both this check
  and `_is_book_link()` in the service.
- **Signed URLs expire** (~5 months out, but treat as short-lived). Always
  resolve at download time, never store/cache the signed URL.
  The countdown page may encode query separators as JavaScript Unicode/hex
  escapes. `_decode_cdn_url` must decode these before parsing or downloading;
  otherwise the expiry gets appended to `md5` and the CDN returns 403.
- **Page selectors WILL drift** — current logic: `<article>` for search
  results; `<form action=".../Fetching_Resource.php">` with hidden `id` and
  `filename` inputs (one per format) on the detail page. The original
  `opdf-scraper` GitHub repo (Krishna-Sivakumar/opdf-scraper) used
  `forms[1]` + `please-wait-for-few-moments-3` — that's stale, do not copy
  it back in.
- **Browser fallback**: `ocean_browser.py` uses the existing `httpx` dependency
  to call a private FlareSolverr service configured by `OCEANOFPDF_BROWSER_URL`.
  `ops/mac/docker-compose.ocean-browser.yml` enables it locally. Browser
  cookies stay with the browser transport; manually saved cookies only go to
  oceanofpdf.com. Browser attempts time out after 60 seconds and failed
  challenges trigger a cooldown. See `ops/mac/README.md` for start/stop commands.
- **Size unknown until download** — `BookResult.size_bytes` is always 0
  for OceanofPDF. The result template hides the size pill when 0.

## Send to Kindle (caveats for future AIs)

- **Email-only delivery** — Amazon does not offer a public REST API for
  Send to Kindle. We email the file as an attachment to the user's
  `<name>@kindle.com` address. Implementation in
  `backend/app/services/kindle.py` (SMTP) + `backend/app/auth/kindle_store.py`
  (per-user address persistence).
- **Admin-configured shared sender** — SMTP host/user/pass/sender live in
  env vars (`KINDLE_SMTP_*`, `KINDLE_SENDER_EMAIL`) and are read via
  `get_settings()`. There is intentionally no per-user SMTP — every user
  sends through the same address, and each user must approve that
  address once at amazon.com → Manage Your Content and Devices →
  Preferences → Personal Document Settings → Approved Personal Document
  E-mail List. Without that one-time approval, Amazon silently drops the
  email; we surface this expectation in the Settings → Kindle UI.
- **`Subject: "Convert"` for PDFs** — Amazon reflows PDFs into native
  Kindle format only when the subject is exactly `Convert`. EPUB/MOBI use
  the book title as subject (Amazon ignores it for native formats).
- **Limits**: 50 MB per attachment (Amazon-enforced); format whitelist in
  `_ALLOWED_EXTS` (pdf/epub/mobi/azw/azw3/doc/docx/txt/rtf/htm/html plus
  common image types).
- **Path resolution**: `/api/v1/books/send-to-kindle` resolves the
  requested path inside the caller's `allowed_roots()` from
  `services/files/manager.py` — same set the Files page uses. Do not
  relax this to accept arbitrary file paths.
- **SMTP is sync** — `smtplib` blocks; we wrap the send in
  `asyncio.to_thread`. If you swap to `aiosmtplib`, just remove the
  thread wrapper.
- **Gmail / Outlook / iCloud all require app passwords**, not the account
  password. Document this when onboarding new admins.

## E-Readers + Send to Kobo (caveats for future AIs)

- **Kindle remains standalone** — Kindle addresses live in
  `backend/app/auth/kindle_store.py` and use the existing SMTP Send to Kindle
  path. Do not force Kindle into a generic e-reader model.
- **Kobo delivery = PiMedia receiver** — `backend/app/routers/kobo.py`,
  `backend/app/auth/kobo_store.py`, and
  `backend/app/services/media/kobo_receiver.py` implement a native
  Send2Ereader-style flow. The Kobo opens `/kobo` in its built-in browser,
  gets a high-entropy receiver session and a short pairing code, then PiMedia
  publishes temporary transfers to that paired receiver. Remote friend links
  require `KOBO_PUBLIC_BASE_URL` and use one-time high-entropy public HTTPS
  URLs; do not imply that `pimedia.local` works for friends outside the LAN.
  PiMedia does **not** use the public send.djazz.se service.
- **No cloud-token Kobo delivery** — there is no Dropbox upload service,
  no OAuth refresh-token storage, and no `cryptography` dependency. Do not
  reintroduce cloud-token storage unless a future change explicitly designs it.
- **Kepubify is optional and real** — `backend/app/services/media/kepubify.py`
  invokes an actual `kepubify` binary when available. Never fake KEPUB by
  renaming EPUB files.
- **Navidrome admin automation is optional** — Subsonic has no user admin API,
  but `backend/app/services/media/navidrome_admin.py` can use a dedicated
  server-side native admin API credential when configured. Keep it fail-closed:
  never expose the admin password/session to the frontend, and report
  Navidrome-only failures without rolling back Jellyfin/Audiobookshelf results.
- **Async delivery** — `queue.py:_auto_kindle_dispatch` (kept name) delivers to
  both Kindle (SMTP) and Kobo (`kobo_device_ids`) after a queued ebook download.
- **Frontend** — Settings → **E-Readers** (`section==='ereaders'`) replaced the
  old Reading tab. Bump `frontend/sw.js` `CACHE_NAME` on any asset change (the
  test asserts the version).
