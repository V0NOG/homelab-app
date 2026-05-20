# Homelab Project

## Overview
FastAPI homelab app: torrent search (apibay + 1337x + Nyaa), music requests (yt-dlp), file manager, YouTube → Jellyfin.
Single unified Alpine.js UI with Jellyfin JWT auth. Runs on Raspberry Pi at pimedia.local.

Clean rebuild — Pi reflashed from scratch, clean-slate deployment.

## Key Commands
Sync backend to Pi:
  rsync -avz --exclude '.venv/' --exclude '__pycache__/' --exclude '*.pyc' \
    ~/Documents/homelab/backend/ von@pimedia.local:~/homelab-app/

Sync frontend to Pi:
  rsync -avz ~/Documents/homelab/frontend/ von@pimedia.local:~/homelab-app/frontend/

Restart service:
  ssh von@pimedia.local "sudo systemctl restart torrent-api-py.service"

Syntax check:
  python3 -c "import ast,os; [ast.parse(open(os.path.join(r,f)).read()) for r,ds,fs in os.walk('backend') for f in fs if f.endswith('.py')]"

## Deployment
- Pi user: von, service: torrent-api-py.service, port 8009
- Venv: ~/homelab-app/.venv/bin/python
- Working dir on Pi: ~/homelab-app/

## Systemd service (Pi)
Location: /etc/systemd/system/torrent-api-py.service
```
[Unit]
Description=Homelab FastAPI App
After=network.target

[Service]
User=von
WorkingDirectory=/home/von/homelab-app
ExecStart=/home/von/homelab-app/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8009
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

## Env vars (systemd override: sudo systemctl edit torrent-api-py.service)
Required:
  Environment="JWT_SECRET=<generate: python3 -c 'import secrets; print(secrets.token_hex(32))'>"
  Environment="TORRENT_API_KEY=<generate: python3 -c 'import secrets; print(secrets.token_hex(16))'>"
Optional:
  Environment="JELLYFIN_URL=http://localhost:8096"
  Environment="JELLYFIN_API_KEY=<from Jellyfin dashboard → API Keys>"
  Environment="NAVIDROME_URL=http://localhost:4533"
  Environment="TMDB_API_KEY=<from themoviedb.org>"
  Environment="CORS_ORIGINS=http://pimedia.local:8009"
  Environment="ENABLE_DOCS=1"   # enables /docs (disabled by default)

## Auth
- Primary: Jellyfin JWT (Authorization: Bearer <token>)
- API key header: X-API-Key or Authorization: Bearer for service-to-service routes
- Navidrome creds: stored per-user at <user_data_dir>/<jellyfin_id>/navidrome.json
- Token auth (MD5+salt) for Navidrome — never plaintext passwords in URLs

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
