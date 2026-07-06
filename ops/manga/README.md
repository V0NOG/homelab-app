# PiMedia Manga Tracker

Self-hosted manga, manhwa, and webtoon tracker integrated with the PiMedia FastAPI/static frontend stack.

## Local development

From the repository root:

```sh
docker compose -f ops/manga/docker-compose.yml up --build
```

Open `http://localhost:8000`. The app uses the normal PiMedia auth flow, so configure Jellyfin auth environment variables if you want to sign in against your server. The SQLite database is stored in the `manga-data` Docker volume at `/data/manga/manga.sqlite3`.

## First-version scope

- Search via pluggable source adapters.
- MangaDex adapter using the documented API.
- Comick adapter as a best-effort fallback using the existing Cloudflare-compatible dependency pattern.
- Series metadata and chapter list caching in SQLite.
- Follow list, current chapter progress, and latest chapter checks.
- Source enablement and priority settings.

Chapter images are not bulk-stored. Metadata and permitted assets are cached; reader/image storage should be configured per source rules in a later reader feature.
