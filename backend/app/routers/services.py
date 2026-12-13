"""
/health                      — unauthenticated liveness probe
/api/services/health         — authenticated service status
/api/services/storage        — disk usage
/api/v1/jellyfin/recently-added
/api/v1/jellyfin/now-playing
/api/v1/jellyfin/refresh
/api/v1/jellyfin/check-titles
/api/v1/jellyfin/library-status
/api/v1/navidrome/recently-added
/api/v1/navidrome/now-playing
"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import time
from math import ceil
from pathlib import Path
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from app.auth.deps import require_admin, require_auth
from app.auth.jwt import verify_token
from app.config import get_settings
from app.services.media import audiobookshelf as abs
from app.services.media import jellyfin as jf
from app.auth.navidrome_store import credentials_for_user
from app.services.media import navidrome as nav

router = APIRouter()

_START_TIME = time.time()
_HEALTH_TTL_SECONDS = 30.0
_HEALTH_CACHE: dict | None = None
_HEALTH_CACHE_AT = 0.0
_HEALTH_REFRESH_TASK: asyncio.Task | None = None

_JELLYFIN_IMAGE_PLACEHOLDER = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="780" viewBox="0 0 520 780">'
    '<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1">'
    '<stop stop-color="#1f2937"/><stop offset="1" stop-color="#0f172a"/></linearGradient></defs>'
    '<rect width="520" height="780" rx="34" fill="url(#g)"/>'
    '<circle cx="400" cy="130" r="120" fill="rgba(255,255,255,.10)"/>'
    '<text x="44" y="704" fill="rgba(255,255,255,.82)" font-family="Arial,sans-serif" font-size="42" font-weight="800">Atrium</text>'
    '</svg>'
)

_AUDIOBOOK_CONTENT_TYPES = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".m4b": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
}


def _require_cookie_auth(req: Request, *cookie_names: str) -> dict:
    try:
        return require_auth(req)
    except HTTPException as e:
        if e.status_code != 401:
            raise
    claims = None
    for cookie_name in cookie_names:
        token = (req.cookies.get(cookie_name) or "").strip()
        claims = verify_token(token) if token else None
        if claims:
            break
    if not claims:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return claims


def _require_image_auth(req: Request) -> dict:
    return _require_cookie_auth(req, "hl_image_token")


def _require_preview_auth(req: Request) -> dict:
    return _require_cookie_auth(req, "hl_preview_token", "hl_image_token")


def _safe_audiobook_path(relative_path: str) -> Path:
    root = get_settings().final_audiobooks_dir.resolve()
    try:
        candidate = (root / str(relative_path or "")).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid audiobook path")
    if candidate == root or not str(candidate).startswith(str(root) + os.sep):
        raise HTTPException(status_code=400, detail="Invalid audiobook path")
    if not candidate.is_file() or candidate.suffix.lower() not in _AUDIOBOOK_CONTENT_TYPES:
        raise HTTPException(status_code=404, detail="Audiobook track not found")
    return candidate


def _stream_audiobook_file(path: Path, range_header: str = "") -> StreamingResponse:
    size = path.stat().st_size
    if size <= 0:
        raise HTTPException(status_code=404, detail="Audiobook track is empty")
    start, end, status_code = 0, size - 1, 200
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "private, max-age=60"}
    if range_header:
        match = re.match(r"bytes=(\d*)-(\d*)$", range_header.strip())
        if not match:
            raise HTTPException(status_code=416, detail="Invalid range")
        start_text, end_text = match.groups()
        if start_text:
            start = int(start_text)
            end = int(end_text) if end_text else size - 1
        else:
            suffix_length = int(end_text or "0")
            if suffix_length <= 0:
                raise HTTPException(status_code=416, detail="Invalid range")
            start, end = max(0, size - suffix_length), size - 1
        if start >= size or end < start:
            raise HTTPException(status_code=416, detail="Range not satisfiable")
        end = min(end, size - 1)
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    length = end - start + 1
    headers["Content-Length"] = str(length)

    def chunks():
        with path.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        chunks(),
        status_code=status_code,
        media_type=_AUDIOBOOK_CONTENT_TYPES[path.suffix.lower()],
        headers=headers,
    )


# ── Liveness ──────────────────────────────────────────────────────────────────

@router.get("/health")
async def health():
    # "app" lets the Homeport mobile app confirm an address really is PiMedia.
    return JSONResponse({"status": "ok", "app": "pimedia"})


# ── Authenticated service health ──────────────────────────────────────────────

async def _probe(url: str, timeout: float = 5.0, auth: tuple[str, str] | None = None) -> dict:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.get(url, auth=auth)
        # 401/403 means PiMedia can't use the service (e.g. a wrong password).
        ok = (r.status_code < 500 and r.status_code not in (401, 403)) or r.status_code == 409
        return {"ok": ok, "status": r.status_code}
    except Exception as e:
        return {"ok": False, "status": None, "error": type(e).__name__}


async def _build_services_health() -> dict:
    settings = get_settings()
    transmission_url = f"http://{settings.transmission_host}:{settings.transmission_port}/transmission/rpc"
    jellyfin_url = f"{settings.jellyfin_url.rstrip('/')}/System/Info/Public" if settings.jellyfin_url else ""
    navidrome_url = f"{settings.navidrome_url.rstrip('/')}/" if settings.navidrome_url else ""
    immich_url = f"{settings.immich_url.rstrip('/')}/api/server/ping" if settings.immich_url else ""

    import asyncio

    async def _not_configured():
        return {"ok": False, "error": "not configured"}

    results = await asyncio.gather(
        _probe(transmission_url, auth=(settings.transmission_username, settings.transmission_password)
               if settings.transmission_username and settings.transmission_password else None),
        _probe(jellyfin_url) if jellyfin_url else _not_configured(),
        _probe(navidrome_url) if navidrome_url else _not_configured(),
        abs.health(),
        _probe(immich_url) if immich_url else _not_configured(),
    )

    return {
        "ok": True,
        "uptime_seconds": int(time.time() - _START_TIME),
        "uptime": ceil(time.time() - _START_TIME),
        "services": {
            "transmission": results[0],
            "jellyfin": results[1],
            "navidrome": results[2],
            "audiobookshelf": results[3],
            "immich": results[4],
        },
    }


@router.get("/api/services/health")
async def services_health(_: None = Depends(require_auth), refresh: bool = False):
    global _HEALTH_CACHE, _HEALTH_CACHE_AT, _HEALTH_REFRESH_TASK
    now = time.monotonic()
    if not refresh and _HEALTH_CACHE and now - _HEALTH_CACHE_AT < _HEALTH_TTL_SECONDS:
        return JSONResponse({**_HEALTH_CACHE, "cached": True, "cached_at": int(_HEALTH_CACHE_AT)})
    if _HEALTH_REFRESH_TASK is None or _HEALTH_REFRESH_TASK.done():
        _HEALTH_REFRESH_TASK = asyncio.create_task(_build_services_health())
    try:
        _HEALTH_CACHE = await asyncio.shield(_HEALTH_REFRESH_TASK)
        _HEALTH_CACHE_AT = time.monotonic()
    except Exception:
        if _HEALTH_CACHE is None:
            _HEALTH_CACHE = {"ok": False, "services": {}}
    return JSONResponse({**_HEALTH_CACHE, "cached": False, "cached_at": int(_HEALTH_CACHE_AT) if _HEALTH_CACHE_AT else None})


def _service_setup_item(service_id: str, name: str, url: str, default_port: int, purpose: str) -> dict:
    raw = (url or "").strip().rstrip("/")
    parsed = urlparse(raw if "://" in raw else f"http://{raw}") if raw else None
    scheme = parsed.scheme if parsed else "http"
    host = parsed.hostname or "" if parsed else ""
    port = parsed.port if parsed and parsed.port else (443 if scheme == "https" else default_port)
    display_url = raw or ""
    tailscale_example = f"http://<tailscale-ip-or-name>:{port}" if port else "http://<tailscale-ip-or-name>"
    return {
        "id": service_id,
        "name": name,
        "purpose": purpose,
        "configured": bool(raw),
        "configured_url": display_url,
        "scheme": scheme,
        "host": host,
        "port": port,
        "tailscale_example": tailscale_example,
    }


@router.get("/api/services/setup-info")
async def services_setup_info(_: None = Depends(require_auth)):
    settings = get_settings()
    public_kobo = (settings.kobo_public_base_url or "").strip().rstrip("/")
    return JSONResponse({
        "services": [
            _service_setup_item("jellyfin", "Jellyfin", settings.jellyfin_url, 8096, "Movies and TV"),
            _service_setup_item("navidrome", "Navidrome", settings.navidrome_url, 4533, "Music"),
            _service_setup_item("audiobookshelf", "Audiobookshelf", settings.audiobookshelf_url, 13378, "Audiobooks and podcasts"),
            _service_setup_item("immich", "Immich", settings.immich_url, 2283, "Photos and videos"),
        ],
        "kobo": {
            "public_enabled": bool(public_kobo),
            "public_url": public_kobo,
            "receiver_path": "/kobo",
            "security": "Only /kobo routes are available on the public Kobo hostname when KOBO_PUBLIC_BASE_URL is configured.",
        },
        "tailscale": {
            "summary": "Use the Tailscale IP or MagicDNS name for the device running the service, then keep the same port number.",
            "examples": [
                "Jellyfin on PiNAS: http://pinas:8096 or http://100.x.y.z:8096",
                "Navidrome on Atrium: http://pimedia:4533 or http://100.x.y.z:4533",
            ],
        },
    })


@router.get("/api/services/storage")
async def storage_info(_: None = Depends(require_auth)):
    return await asyncio.to_thread(_storage_info_sync)


def _storage_info_sync():
    settings = get_settings()
    named_paths = {
        "media": settings.staging_base_dir.parent if settings.staging_base_dir.exists() else settings.staging_base_dir,
        "music": settings.final_music_dir,
        "movies": settings.final_movies_dir,
        "tv": settings.final_tv_dir,
        "audiobooks": settings.final_audiobooks_dir,
        "books": settings.final_books_dir,
        "youtube": settings.youtube_base_dir,
    }
    # Group by device so paths on the same disk aren't shown as duplicates
    devices: dict[int, dict] = {}
    for name, path in named_paths.items():
        actual = path if path.exists() else None
        try:
            dev = os.stat(str(actual)).st_dev if actual else None
        except Exception:
            dev = None
        if dev not in devices:
            devices[dev] = {"names": [], "path": actual}
        devices[dev]["names"].append(name)

    result = {}
    for dev_id, info in devices.items():
        label = info["names"][0]
        try:
            probe = str(info["path"]) if info["path"] else "/"
            du = shutil.disk_usage(probe)
            result[label] = {
                "total_gb": round(du.total / 1e9, 1),
                "used_gb": round(du.used / 1e9, 1),
                "free_gb": round(du.free / 1e9, 1),
                "used_pct": round(du.used / du.total * 100, 1) if du.total else 0,
                "paths": info["names"],
            }
        except Exception:
            result[label] = None
    return JSONResponse(result)


_CATS_CACHE: dict | None = None
_CATS_CACHE_TIME: float = 0.0
_CATS_TTL = 86400  # daily — recursive size walks are expensive on a Pi
_CATS_REFRESH_TASK: asyncio.Task | None = None


def _storage_cache_file():
    return get_settings().musicreq_base_dir / "cache" / "storage_categories.json"


def _read_storage_cache() -> dict | None:
    try:
        fp = _storage_cache_file()
        if not fp.exists():
            return None
        data = json.loads(fp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _write_storage_cache(data: dict) -> None:
    try:
        fp = _storage_cache_file()
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(fp)
    except Exception:
        pass


def _category_stats(path):
    """Count immediate children and total regular bytes in one walk."""
    root = str(path)
    stack = [root]
    dirs = files = size = 0
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        directory = entry.is_dir(follow_symlinks=False)
                        if current == root:
                            if directory:
                                dirs += 1
                            else:
                                files += 1
                        if directory:
                            stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            size += entry.stat(follow_symlinks=False).st_size
                    except OSError:
                        continue
        except OSError:
            continue
    return dirs + files, dirs, files, size


async def _build_storage_categories() -> dict:
    now = time.time()
    settings = get_settings()
    specs = [
        ("movies",     "Movies",     settings.final_movies_dir),
        ("tv",         "TV Shows",   settings.final_tv_dir),
        ("music",      "Music",      settings.final_music_dir),
        ("audiobooks", "Audiobooks", settings.final_audiobooks_dir),
        ("books",      "Books",      settings.final_books_dir),
        ("downloads",  "Downloads",  settings.staging_base_dir),
    ]

    def scan_one(cat_id, name, path):
        exists = bool(path and path.exists())
        total, dirs, files, size = _category_stats(path) if exists else (0, 0, 0, 0)
        return {
            "id": cat_id, "name": name, "size_bytes": size,
            "count": total, "dirs": dirs, "files": files,
            "exists": exists, "path": str(path) if path else None,
        }

    # Limit simultaneous metadata walks across the same NAS.
    slots = asyncio.Semaphore(2)

    async def scan(spec):
        async with slots:
            return await asyncio.to_thread(scan_one, *spec)

    cats = list(await asyncio.gather(*(scan(spec) for spec in specs)))
    global _CATS_CACHE, _CATS_CACHE_TIME
    result = await asyncio.to_thread(_finish_storage, settings, cats, now)
    _CATS_CACHE = result
    _CATS_CACHE_TIME = now
    return result


def _finish_storage(settings, cats, now):
    # Probe the canonical media volume for disk-level totals.
    probe = None
    for p in (settings.final_movies_dir, settings.final_music_dir, settings.staging_base_dir):
        if p and p.exists():
            probe = p
            break

    disk_info = None
    other_size = 0
    other_exists = False
    try:
        if probe:
            du = shutil.disk_usage(str(probe))
            disk_info = {
                "total_bytes": du.total,
                "used_bytes":  du.used,
                "free_bytes":  du.free,
                "used_pct":    round(du.used / du.total * 100, 1) if du.total else 0,
            }
            cat_sum = sum(c.get("size_bytes", 0) for c in cats)
            other_size = max(0, du.used - cat_sum)
            other_exists = True
    except Exception:
        pass

    cats.append({
        "id": "other", "name": "Other",
        "size_bytes": other_size,
        "count": 0, "dirs": 0, "files": 0,
        "exists": other_exists,
        "path": None,
    })

    result = {"categories": cats, "disk": disk_info, "cached_at": int(now), "cache_ttl_seconds": _CATS_TTL}
    _write_storage_cache(result)
    return result


def _cached_storage_categories() -> dict | None:
    global _CATS_CACHE, _CATS_CACHE_TIME
    if _CATS_CACHE:
        return _CATS_CACHE
    cached = _read_storage_cache()
    if cached:
        _CATS_CACHE = cached
        _CATS_CACHE_TIME = float(cached.get("cached_at") or 0)
        return cached
    return None


def _storage_cache_payload(data: dict, *, refreshing: bool = False) -> dict:
    out = dict(data)
    cached_at = float(out.get("cached_at") or 0)
    age = max(0, int(time.time() - cached_at)) if cached_at else None
    out["cache"] = {
        "cached": True,
        "cached_at": int(cached_at) if cached_at else None,
        "age_seconds": age,
        "ttl_seconds": _CATS_TTL,
        "stale": bool(age is not None and age > _CATS_TTL),
        "refreshing": refreshing,
    }
    return out


async def _refresh_storage_categories_background() -> None:
    global _CATS_REFRESH_TASK
    try:
        await _build_storage_categories()
    finally:
        _CATS_REFRESH_TASK = None


@router.get("/api/services/storage/categories")
async def storage_categories(refresh: bool = False, _: None = Depends(require_auth)):
    global _CATS_REFRESH_TASK
    if refresh:
        cached = _cached_storage_categories()
        if _CATS_REFRESH_TASK is None or _CATS_REFRESH_TASK.done():
            _CATS_REFRESH_TASK = asyncio.create_task(_refresh_storage_categories_background())
        if cached:
            return JSONResponse(_storage_cache_payload(cached, refreshing=True))
        return JSONResponse({
            "categories": [],
            "disk": None,
            "cached_at": None,
            "cache_ttl_seconds": _CATS_TTL,
            "cache": {
                "cached": False,
                "cached_at": None,
                "age_seconds": None,
                "ttl_seconds": _CATS_TTL,
                "stale": True,
                "refreshing": True,
            },
        })

    cached = _cached_storage_categories()
    if cached:
        age = time.time() - float(cached.get("cached_at") or 0)
        refreshing = False
        if age > _CATS_TTL and (_CATS_REFRESH_TASK is None or _CATS_REFRESH_TASK.done()):
            _CATS_REFRESH_TASK = asyncio.create_task(_refresh_storage_categories_background())
            refreshing = True
        return JSONResponse(_storage_cache_payload(cached, refreshing=refreshing))

    if _CATS_REFRESH_TASK is None or _CATS_REFRESH_TASK.done():
        _CATS_REFRESH_TASK = asyncio.create_task(_refresh_storage_categories_background())
    return JSONResponse({
        "categories": [],
        "disk": None,
        "cached_at": None,
        "cache_ttl_seconds": _CATS_TTL,
        "cache": {
            "cached": False,
            "cached_at": None,
            "age_seconds": None,
            "ttl_seconds": _CATS_TTL,
            "stale": True,
            "refreshing": True,
        },
    })


# ── Jellyfin ──────────────────────────────────────────────────────────────────

@router.get("/api/v1/jellyfin/recently-added")
async def jellyfin_recently_added(req: Request):
    require_auth(req)
    items = await jf.recently_added()
    return JSONResponse({"items": items})


@router.get("/api/v1/jellyfin/items/{item_id}/image")
async def jellyfin_item_image(item_id: str, req: Request):
    _require_image_auth(req)
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        raise HTTPException(status_code=404, detail="Jellyfin artwork unavailable")
    params = {
        "maxWidth": (req.query_params.get("maxWidth") or "520").strip(),
        "quality": (req.query_params.get("quality") or "88").strip(),
    }
    tag = (req.query_params.get("tag") or "").strip()
    if tag:
        params["tag"] = tag
    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True, trust_env=False) as client:
            res = await client.get(
                f"{settings.jellyfin_url.rstrip('/')}/Items/{item_id}/Images/Primary",
                headers=jf._headers(),
                params=params,
            )
        if res.status_code >= 400:
            return Response(
                content=_JELLYFIN_IMAGE_PLACEHOLDER,
                media_type="image/svg+xml",
                headers={"Cache-Control": "no-store"},
            )
        media_type = res.headers.get("content-type") or "image/jpeg"
        return Response(
            content=res.content,
            media_type=media_type,
            headers={
                "Cache-Control": "public, max-age=604800, immutable",
                "Content-Length": str(len(res.content)),
            },
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Could not load Jellyfin artwork")


@router.get("/api/v1/jellyfin/now-playing")
async def jellyfin_now_playing(req: Request):
    require_auth(req)
    sessions = await jf.now_playing()
    return JSONResponse({"sessions": sessions})


@router.post("/api/v1/jellyfin/refresh")
async def jellyfin_refresh(req: Request):
    require_admin(req)
    ok = await jf.refresh_library()
    return JSONResponse({"ok": ok})


@router.post("/api/v1/jellyfin/check-titles")
async def jellyfin_check_titles(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    titles = (body.get("titles") or [])[:50]
    result = await jf.check_titles(titles)
    return JSONResponse({"matches": result})


@router.get("/api/v1/jellyfin/library-status")
async def jellyfin_library_status(_: None = Depends(require_auth)):
    settings = get_settings()
    folders = await jf.get_virtual_folders()
    return JSONResponse({"configured": bool(settings.jellyfin_url), "folders": folders})


# ── Navidrome ─────────────────────────────────────────────────────────────────

@router.get("/api/v1/navidrome/recently-added")
async def navidrome_recently_added(req: Request):
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    items = await nav.recently_added(user=user, password=password)
    return JSONResponse({"items": items})


async def _require_navidrome_identity(claims: dict) -> tuple[str, str]:
    user, password = await nav.viewer_credentials(claims)
    if not user or not password:
        raise HTTPException(status_code=409, detail="Link your personal Navidrome library before managing playlists")
    return user, password


def _playlist_for_viewer(item: dict, viewer: str) -> dict | None:
    if not isinstance(item, dict):
        return None
    owner = str(item.get("owner") or "").strip()
    is_owner = bool(owner and owner.casefold() == str(viewer or "").strip().casefold())
    is_public = bool(item.get("public"))
    if not is_owner and not is_public:
        return None
    return {
        **item,
        "is_owner": is_owner,
        "can_edit": is_owner,
        "visibility": "public" if is_public else "private",
    }


async def _owned_playlist_or_error(playlist_id: str, user: str, password: str) -> dict:
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    if not item:
        raise HTTPException(status_code=404, detail="Playlist not found")
    owner = str(item.get("owner") or "").strip()
    if not owner or owner.casefold() != user.casefold():
        raise HTTPException(status_code=403, detail="Only the playlist owner can change this playlist")
    return item


async def _public_playlist_access(item: dict, viewer: str, password: str) -> tuple[dict, tuple[str, str]] | None:
    if not item or not item.get("public"):
        return None
    owner = str(item.get("owner") or "")
    if owner.casefold() != viewer.casefold():
        credentials = await asyncio.to_thread(credentials_for_user, owner)
        if credentials:
            # Navidrome filters tracks by library. The sharing user's own account
            # supplies the full list, including only tracks they can access.
            shared = await nav.playlist_detail(item["id"], user=credentials[0], password=credentials[1])
            if not shared or not shared.get("public") or str(shared.get("owner") or "").casefold() != owner.casefold():
                return None
            return shared, credentials
    return item, (viewer, password)


async def _playlist_tracks_for_viewer(item: dict, viewer: str, password: str) -> dict | None:
    row = _playlist_for_viewer(item, viewer)
    if not row or row["is_owner"]:
        return row
    shared = await _public_playlist_access(row, viewer, password)
    if not shared:
        return None
    row = _playlist_for_viewer(shared[0], viewer)
    row["sharedPlaylistId"] = row["id"]
    row["tracks"] = [
        {**track, "path": "", "starred": "", "played": "", "playCount": 0,
         "libraryStatus": "shared", "sharedPlaylistId": row["id"]}
        for track in row.get("tracks", [])
    ]
    return row


async def _require_public_playlist_track(claims: dict, playlist_id: str, field: str, value: str) -> tuple[str, str]:
    user, password = await _require_navidrome_identity(claims)
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    shared = await _public_playlist_access(item, user, password)
    if not shared or not any(track.get(field) == value for track in shared[0].get("tracks", [])):
        raise HTTPException(status_code=404, detail="Media is unavailable in this public playlist")
    return shared[1]


@router.get("/api/v1/navidrome/songs")
async def navidrome_songs(req: Request, limit: int = 1000, refresh: bool = False):
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    return JSONResponse(await nav.songs(limit=limit, refresh=refresh, user=user, password=password))


@router.get("/api/v1/navidrome/search")
async def navidrome_search(req: Request, q: str = Query(..., max_length=280)):
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    query = q.strip()
    if not query:
        return {"items": []}
    tracks = await nav.search_tracks(query, song_count=30, user=user, password=password)
    return {"items": [nav._song_public(song) for song in tracks if isinstance(song, dict)]}


@router.post("/api/v1/navidrome/offline/check")
async def navidrome_offline_check(req: Request):
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    body = await req.json()
    ids = body.get("ids") if isinstance(body, dict) else None
    if not isinstance(ids, list) or len(ids) > 100 or any(not isinstance(i, str) or not 1 <= len(i) <= 128 for i in ids):
        raise HTTPException(400, "Provide at most 100 song IDs")
    scan = await nav._get('/rest/getScanStatus.view', user=user, password=password)
    if scan.get('status') != 'ok' or scan.get('scanStatus', {}).get('scanning'):
        return {"deferred": True, "items": [], "missing": []}
    gate = asyncio.Semaphore(6)
    async def check(ident):
        async with gate:
            value = await nav._get('/rest/getSong.view', {'id': ident}, user=user, password=password)
            if value.get('status') == 'ok' and value.get('song', {}).get('id') == ident:
                return nav._song_public(value['song']), None
            # Connection/auth errors must never delete offline downloads.
            if str((value.get('error') or {}).get('code')) == '70':
                return None, ident
            return None, None
    rows = await asyncio.gather(*(check(ident) for ident in dict.fromkeys(ids)))
    missing = [ident for _, ident in rows if ident]
    replacements = []
    if missing and get_settings().music_private_root:
        from app.services.music.personal_accounts import migrated_song_ids
        try:
            for previous, replacement in (await migrated_song_ids(user, missing)).items():
                item, _ = await check(replacement)
                if item:
                    replacements.append({'previousId': previous, 'item': item})
                    missing.remove(previous)
        except Exception:
            # A failed migration lookup is not proof that the saved song was
            # deleted. Keep it until the next successful reconciliation.
            missing = []
    return {"items": [item for item, _ in rows if item], "missing": missing, "replacements": replacements}


@router.get("/api/v1/navidrome/similar/{song_id}")
async def navidrome_similar(req: Request, song_id: str, limit: int = 20, exclude: str = "",
                            title: str = "", artist: str = "", album: str = ""):
    """Library songs like this one, for queue autoplay ("song radio").

    song_id may be "_" when the seed is not a Navidrome song (a local file, an
    offline copy or a recommendation preview); title/artist then pick the seed.
    """
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    from app.services.music import autoplay
    skip = {part.strip() for part in exclude.split(",") if part.strip()}
    return JSONResponse(await autoplay.similar_songs("" if song_id == "_" else song_id, limit=limit, exclude=skip,
                                                         title=title, artist=artist, album=album,
                                                         user=user, password=password))


@router.get("/api/v1/navidrome/playlists")
async def navidrome_playlists(req: Request):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    semaphore = asyncio.Semaphore(6)

    async def visible(item):
        async with semaphore:
            return await _playlist_tracks_for_viewer(item, user, password)

    playlists = await nav.playlists(user=user, password=password)
    items = [row for row in await asyncio.gather(*(visible(item) for item in playlists)) if row]
    items.sort(key=lambda item: (not item["is_owner"], str(item.get("name") or "").casefold()))
    return JSONResponse({"items": items, "viewer": user})


@router.get("/api/v1/navidrome/playlists/summary")
async def navidrome_playlist_summary(req: Request):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    items = [row for item in await nav.playlist_summaries(user=user, password=password) if (row := _playlist_for_viewer(item, user))]
    items.sort(key=lambda item: (not item["is_owner"], str(item.get("name") or "").casefold()))
    return JSONResponse({"items": items, "count": len(items), "viewer": user})


@router.get("/api/v1/navidrome/playlists/{playlist_id}")
async def navidrome_playlist_detail(req: Request, playlist_id: str):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    item = await _playlist_tracks_for_viewer(item, user, password) if item else None
    if not item:
        raise HTTPException(status_code=404, detail="Playlist not found")
    return JSONResponse({"item": item, "viewer": user})


@router.post("/api/v1/navidrome/playlists/{playlist_id}/save-to-library")
async def navidrome_playlist_save_to_library(req: Request, playlist_id: str):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    shared = await _public_playlist_access(item, user, password)
    if not shared or str(shared[0].get("owner") or "").casefold() == user.casefold():
        raise HTTPException(status_code=404, detail="Public shared playlist not found")
    if str(shared[1][0]).casefold() != str(shared[0].get("owner") or "").casefold():
        raise HTTPException(status_code=409, detail="The playlist owner's music account is unavailable")
    from app.services.music import personal_library
    if not personal_library.enabled():
        raise HTTPException(status_code=409, detail="Personal music libraries are unavailable")
    try:
        result = await asyncio.to_thread(personal_library.link_shared_tracks, shared[0]["owner"], user, shared[0].get("tracks") or [])
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    result["scanQueued"] = await nav.start_scan() if result["linked"] else False
    return JSONResponse(result)


@router.post("/api/v1/navidrome/tracks/{song_id}/favorite")
async def navidrome_track_favorite(req: Request, song_id: str):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    body = await req.json()
    if not isinstance(body, dict) or not isinstance(body.get("favorite"), bool):
        raise HTTPException(status_code=400, detail="favorite must be a boolean")
    song = await nav._get("/rest/getSong.view", {"id": song_id}, user=user, password=password)
    if song.get("status") != "ok" or str((song.get("song") or {}).get("id")) != song_id:
        raise HTTPException(status_code=404, detail="Song unavailable in your library")
    if not await nav.set_song_starred(song_id, body["favorite"], user=user, password=password):
        raise HTTPException(status_code=502, detail="Could not update favorite")
    from app.services.music import recommendations as music_recommendations
    music_recommendations.invalidate_user_recommendations(music_recommendations.user_key_from_claims(claims))
    return JSONResponse({"ok": True, "id": song_id, "favorite": body["favorite"]})


@router.post("/api/v1/navidrome/playlists")
async def navidrome_playlist_create(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    name = str((body or {}).get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name is required")
    user, password = await _require_navidrome_identity(claims)
    playlist_id = await nav.create_playlist(name, user=user, password=password)
    if not playlist_id:
        raise HTTPException(status_code=502, detail="Could not create playlist")
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    item = _playlist_for_viewer(item, user) if item else None
    return JSONResponse({"ok": True, "item": item or {"id": playlist_id, "name": name, "owner": user, "public": False, "is_owner": True, "can_edit": True, "visibility": "private"}})


@router.post("/api/v1/navidrome/playlists/{playlist_id}")
async def navidrome_playlist_update(req: Request, playlist_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    name = body.get("name") if isinstance(body, dict) else None
    add_track_ids = body.get("add_track_ids") if isinstance(body, dict) else None
    remove_indexes = body.get("remove_indexes") if isinstance(body, dict) else None
    public = body.get("public") if isinstance(body, dict) else None
    if add_track_ids is not None and not isinstance(add_track_ids, list):
        raise HTTPException(status_code=400, detail="add_track_ids must be a list")
    if remove_indexes is not None and not isinstance(remove_indexes, list):
        raise HTTPException(status_code=400, detail="remove_indexes must be a list")
    if public is not None and not isinstance(public, bool):
        raise HTTPException(status_code=400, detail="public must be a boolean")
    user, password = await _require_navidrome_identity(claims)
    await _owned_playlist_or_error(playlist_id, user, password)
    ok = await nav.update_playlist(
        playlist_id,
        name=name,
        add_track_ids=[str(track_id or "").strip() for track_id in (add_track_ids or []) if str(track_id or "").strip()],
        remove_indexes=[int(index) for index in (remove_indexes or [])],
        public=public,
        user=user,
        password=password,
    )
    if not ok:
        raise HTTPException(status_code=502, detail="Could not update playlist")
    item = await nav.playlist_detail(playlist_id, user=user, password=password)
    if not item:
        raise HTTPException(status_code=404, detail="Playlist not found after update")
    return JSONResponse({"ok": True, "item": _playlist_for_viewer(item, user)})


@router.delete("/api/v1/navidrome/playlists/{playlist_id}")
async def navidrome_playlist_delete(req: Request, playlist_id: str):
    claims = require_auth(req)
    user, password = await _require_navidrome_identity(claims)
    await _owned_playlist_or_error(playlist_id, user, password)
    ok = await nav.delete_playlist(playlist_id, user=user, password=password)
    if not ok:
        raise HTTPException(status_code=502, detail="Could not delete playlist")
    return JSONResponse({"ok": True})


@router.get("/api/v1/navidrome/albums/{album_id}")
async def navidrome_album_detail(req: Request, album_id: str):
    claims = require_auth(req)
    user, password = await nav.viewer_credentials(claims)
    try:
        item = await nav.album_detail(album_id, user=user, password=password)
    except nav.NavidromeUnavailable:
        raise HTTPException(status_code=502, detail="Navidrome is unavailable")
    if not item:
        raise HTTPException(status_code=404, detail="Album not found")
    return JSONResponse({"item": item})


@router.get("/api/v1/navidrome/cover/_hd")
async def navidrome_cover_hd(req: Request, artist: str = "", title: str = "", album: str = "", id: str = "", size: str = "large"):
    """Large cover art for the expanded player (correct album from iTunes /
    MusicBrainz / Deezer, then Navidrome full size).

    Lives under /cover/ so the path-scoped hl_image_token cookie reaches it.
    """
    claims = _require_image_auth(req)
    from app.services.music import hires_art
    if size not in {"small", "large"}:
        raise HTTPException(status_code=400, detail="Invalid artwork size")
    result = await hires_art.album_art(artist, title, album, size, wait=2 if size == "small" else None)
    if not result and size == "small" and hires_art.is_pending(artist, title, album):
        return Response(status_code=202, headers={"Cache-Control": "no-store", "Retry-After": "2", "X-PiMedia-Art-Pending": "1"})
    if not result and id:
        user, password = await nav.viewer_credentials(claims)
        resp = await nav._get_raw("/rest/getCoverArt.view", {"id": id}, user=user, password=password, timeout=8.0)
        if resp is not None and resp.headers.get("content-type", "").startswith("image/") and resp.content:
            result = (resp.content, resp.headers.get("content-type", "image/jpeg").split(";")[0])
    if not result:
        raise HTTPException(status_code=404, detail="No large cover art found")
    data, content_type = result
    return Response(content=data, media_type=content_type,
                    headers={"Cache-Control": "private, max-age=2592000"})


# How long a list/grid cover waits for a first-time catalogue lookup before
# showing Navidrome's embedded art (the lookup carries on and is cached).
_COVER_LOOKUP_WAIT = 1.0


@router.get("/api/v1/navidrome/cover/{cover_id:path}")
async def navidrome_cover(req: Request, cover_id: str, playlist: str = ""):
    claims = _require_image_auth(req)
    if playlist:
        user, password = await _require_public_playlist_track(claims, playlist, "coverArt", cover_id)
        art = await nav.cover_art(cover_id, user=user, password=password)
        if not art:
            raise HTTPException(status_code=404, detail="Cover art not found")
        data, content_type = art
        return Response(content=data, media_type=content_type, headers={"Cache-Control": "no-store"})
    user, password = await nav.viewer_credentials(claims)
    from app.services.music import hires_art
    result = None
    pending = False
    try:
        meta = await nav.cover_metadata(cover_id, user=user, password=password)
    except Exception:
        meta = None
    if meta:
        result = await hires_art.album_art(meta.get("artist", ""), meta.get("title", ""), meta.get("album", ""),
                                           "small", wait=_COVER_LOOKUP_WAIT)
        pending = not result and hires_art.is_pending(meta.get("artist", ""), meta.get("title", ""), meta.get("album", ""))
    if not result:
        result = await nav.cover_art(cover_id, user=user, password=password)
    if not result:
        raise HTTPException(status_code=404, detail="Cover art not found")
    data, content_type = result
    etag = '"' + hashlib.sha256(data).hexdigest()[:24] + '"'
    if pending:
        # The right cover is still being looked up: let the next view get it.
        headers = {"Cache-Control": "private, max-age=60", "X-PiMedia-Art-Pending": "1"}
    else:
        headers = {"Cache-Control": "private, max-age=60", "ETag": etag}
    if not pending and req.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=content_type, headers=headers)


@router.get("/api/v1/navidrome/tracks/{track_id}/stream")
async def navidrome_track_stream(req: Request, track_id: str, playlist: str = ""):
    claims = _require_preview_auth(req)
    if playlist:
        user, password = await _require_public_playlist_track(claims, playlist, "id", track_id)
    else:
        user, password = await nav.viewer_credentials(claims)
    result = await nav.open_track_stream(
        track_id,
        range_header=req.headers.get("range") or "",
        user=user,
        password=password,
    )
    if not result:
        raise HTTPException(status_code=404, detail="Track stream not available")
    client, upstream = result
    content_type = (upstream.headers.get("content-type") or "audio/mpeg").split(";", 1)[0]
    headers = {
        "Accept-Ranges": upstream.headers.get("accept-ranges") or "bytes",
        "Cache-Control": "no-store" if playlist else "private, max-age=60",
    }
    for name in ("content-length", "content-range", "etag", "last-modified"):
        value = upstream.headers.get(name)
        if value:
            headers[name.title()] = value

    async def chunks():
        try:
            async for chunk in upstream.aiter_bytes(256 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        chunks(),
        status_code=upstream.status_code,
        media_type=content_type,
        headers=headers,
    )


@router.get("/api/v1/navidrome/now-playing")
async def navidrome_now_playing(req: Request):
    claims = require_auth(req)
    user, _ = await nav.viewer_credentials(claims)
    items = await nav.now_playing() if user != "" else []
    if user is not None:
        items = [item for item in items if str(item.get("username") or "").casefold() == user.casefold()]
    return JSONResponse({"items": items})


@router.post("/api/v1/navidrome/refresh")
async def navidrome_refresh(req: Request):
    require_admin(req)
    ok = await nav.start_scan()
    return JSONResponse({"ok": ok})


@router.post("/api/v1/audiobookshelf/refresh")
async def audiobookshelf_refresh(req: Request):
    require_admin(req)
    result = await abs.scan_library()
    return JSONResponse(result)


@router.get("/api/v1/audiobookshelf/libraries")
async def audiobookshelf_libraries(req: Request):
    require_admin(req)
    result = await abs.list_libraries()
    return JSONResponse(result)


# ── Books / Audiobooks recently-added ─────────────────────────────────────────

@router.get("/api/v1/books/recently-added")
async def books_recently_added(req: Request):
    claims = require_auth(req)
    import asyncio
    from app.services.media import library_scan
    from app.services.books import activity as book_activity
    settings = get_settings()
    from app.services.books import covers as book_covers
    items = await asyncio.to_thread(library_scan.recent_books, settings.final_books_dir, 500)
    identities = [claims.get("sub"), claims.get("username"), claims.get("display_name"), claims.get("jellyfin_id")]
    visible = book_activity.filter_for_user(items, identities)
    # Every library book gets a server cover URL (embedded EPUB art or a
    # catalogue lookup, cached on disk). The client falls back to its
    # generated card only if that request 404s.
    for item in visible:
        if item.get("rel") and not item.get("cover_url"):
            item["cover_url"] = book_covers.library_cover_url(item["rel"], item.get("mtime"))
    return JSONResponse({"items": visible})


@router.get("/api/v1/audiobooks/recently-added")
async def audiobooks_recently_added(req: Request):
    return await _audiobook_items(req, 24)


@router.get("/api/v1/audiobooks/library")
async def audiobooks_library(req: Request):
    return await _audiobook_items(req, 240)


async def _audiobook_items(req: Request, limit: int):
    from app.services.books import audiobook_access
    from app.services.media import library_scan

    claims = require_auth(req)
    root = get_settings().final_audiobooks_dir
    paths = audiobook_access.visible_paths(claims)
    items = await asyncio.to_thread(library_scan.audiobook_library, root, limit, paths)
    return JSONResponse({"items": items})


@router.get("/api/v1/audiobooks/stream")
async def audiobook_stream(req: Request, path: str):
    from app.services.books import audiobook_access

    claims = _require_preview_auth(req)
    file = _safe_audiobook_path(path)
    if not audiobook_access.can_read(file, claims):
        raise HTTPException(404, "Audiobook track not found")
    return _stream_audiobook_file(file, req.headers.get("range") or "")
