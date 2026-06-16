import logging
from typing import Any

import httpx

from app.config import get_settings

logger = logging.getLogger("services.media.audiobookshelf")


def _base_url() -> str:
    return get_settings().audiobookshelf_url.rstrip("/")


def configured() -> bool:
    settings = get_settings()
    return bool(
        settings.audiobookshelf_url
        and settings.audiobookshelf_api_token
        and settings.audiobookshelf_library_id
    )


async def health() -> dict[str, Any]:
    settings = get_settings()
    if not settings.audiobookshelf_url:
        return {"ok": False, "configured": False, "error": "not configured"}
    url = f"{_base_url()}/ping"
    try:
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            r = await client.get(url)
        return {"ok": r.status_code < 500, "configured": configured(), "status": r.status_code}
    except Exception as e:
        return {"ok": False, "configured": configured(), "status": None, "error": type(e).__name__}


async def list_libraries() -> dict[str, Any]:
    settings = get_settings()
    if not settings.audiobookshelf_url or not settings.audiobookshelf_api_token:
        return {"ok": False, "configured": False, "error": "not configured", "libraries": []}
    url = f"{_base_url()}/api/libraries"
    headers = {"Authorization": f"Bearer {settings.audiobookshelf_api_token}"}
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            r = await client.get(url, headers=headers)
        if r.status_code >= 400:
            logger.warning("Audiobookshelf library list failed status=%s", r.status_code)
            return {"ok": False, "configured": configured(), "status": r.status_code, "libraries": []}
        data = r.json()
        libraries = data.get("libraries") if isinstance(data, dict) else data
        safe = [
            {"id": item.get("id"), "name": item.get("name")}
            for item in (libraries or [])
            if isinstance(item, dict)
        ]
        return {"ok": True, "configured": configured(), "status": r.status_code, "libraries": safe}
    except Exception as e:
        logger.warning("Audiobookshelf library list failed: %s", e)
        return {"ok": False, "configured": configured(), "status": None, "error": type(e).__name__, "libraries": []}


async def scan_library() -> dict[str, Any]:
    settings = get_settings()
    if not configured():
        return {"ok": False, "configured": False, "error": "not configured"}
    url = f"{_base_url()}/api/libraries/{settings.audiobookshelf_library_id}/scan"
    headers = {"Authorization": f"Bearer {settings.audiobookshelf_api_token}"}
    timeout = max(1.0, float(settings.audiobookshelf_scan_timeout_seconds or 20.0))
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.post(url, headers=headers)
        ok = 200 <= r.status_code < 300
        if ok:
            logger.info("Audiobookshelf scan requested status=%s library=%s", r.status_code, settings.audiobookshelf_library_id)
            return {"ok": True, "configured": True, "status": r.status_code}
        logger.warning("Audiobookshelf scan failed status=%s library=%s", r.status_code, settings.audiobookshelf_library_id)
        return {"ok": False, "configured": True, "status": r.status_code, "error": "scan request failed"}
    except Exception as e:
        logger.warning("Audiobookshelf scan failed library=%s: %s", settings.audiobookshelf_library_id, type(e).__name__)
        return {"ok": False, "configured": True, "status": None, "error": type(e).__name__}
