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
import os
import shutil
import time
from math import ceil

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_admin, require_auth
from app.config import get_settings
from app.services.media import jellyfin as jf
from app.services.media import navidrome as nav

router = APIRouter()

_START_TIME = time.time()


# ── Liveness ──────────────────────────────────────────────────────────────────

@router.get("/health")
async def health():
    return JSONResponse({"status": "ok"})


# ── Authenticated service health ──────────────────────────────────────────────

async def _probe(url: str, timeout: float = 5.0) -> dict:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.get(url)
        ok = r.status_code < 500 or r.status_code == 409
        return {"ok": ok, "status": r.status_code}
    except Exception as e:
        return {"ok": False, "status": None, "error": type(e).__name__}


@router.get("/api/services/health")
async def services_health(_: None = Depends(require_auth)):
    settings = get_settings()
    transmission_url = f"http://{settings.transmission_host}:{settings.transmission_port}/transmission/rpc"
    jellyfin_url = f"{settings.jellyfin_url.rstrip('/')}/System/Info/Public" if settings.jellyfin_url else ""
    navidrome_url = f"{settings.navidrome_url.rstrip('/')}/" if settings.navidrome_url else ""

    import asyncio

    async def _not_configured():
        return {"ok": False, "error": "not configured"}

    results = await asyncio.gather(
        _probe(transmission_url),
        _probe(jellyfin_url) if jellyfin_url else _not_configured(),
        _probe(navidrome_url) if navidrome_url else _not_configured(),
    )

    return JSONResponse({
        "ok": True,
        "uptime_seconds": int(time.time() - _START_TIME),
        "uptime": ceil(time.time() - _START_TIME),
        "services": {
            "transmission": results[0],
            "jellyfin": results[1],
            "navidrome": results[2],
        },
    })


@router.get("/api/services/storage")
async def storage_info(_: None = Depends(require_auth)):
    settings = get_settings()
    named_paths = {
        "media": settings.staging_base_dir.parent if settings.staging_base_dir.exists() else settings.staging_base_dir,
        "music": settings.final_music_dir,
        "movies": settings.final_movies_dir,
        "tv": settings.final_tv_dir,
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


# ── Jellyfin ──────────────────────────────────────────────────────────────────

@router.get("/api/v1/jellyfin/recently-added")
async def jellyfin_recently_added(req: Request):
    require_auth(req)
    items = await jf.recently_added()
    return JSONResponse({"items": items})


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
    require_auth(req)
    items = await nav.recently_added()
    return JSONResponse({"items": items})


@router.get("/api/v1/navidrome/now-playing")
async def navidrome_now_playing(req: Request):
    require_auth(req)
    items = await nav.now_playing()
    return JSONResponse({"items": items})
