"""
Jellyfin HTTP client — library status, recently-added, now-playing, refresh.
"""
import asyncio
import logging
import time
from typing import Any, Optional

import httpx

from app.config import get_settings

logger = logging.getLogger("services.jellyfin")

_LIBRARY_CACHE: set = set()
_LIBRARY_LOCK = asyncio.Lock()
_LIBRARY_LAST_FETCH: float = 0.0
_LIBRARY_TTL = 3600.0  # refresh library cache hourly

_EMBY_AUTH = 'MediaBrowser Client="Homelab", Device="Server", DeviceId="homelab-local", Version="1.0"'


def _headers(token: Optional[str] = None) -> dict:
    settings = get_settings()
    h = {"X-Emby-Authorization": _EMBY_AUTH}
    if token or settings.jellyfin_api_key:
        h["X-Emby-Token"] = token or settings.jellyfin_api_key
    return h


def _base() -> str:
    return get_settings().jellyfin_url.rstrip("/")


async def _get(path: str, **params) -> dict:
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            r = await client.get(f"{_base()}{path}", headers=_headers(), params=params)
        return r.json() if r.status_code < 400 else {}
    except Exception as e:
        logger.debug("Jellyfin GET %s failed: %s", path, e)
        return {}


async def refresh_library(library_id: Optional[str] = None) -> bool:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return False
    try:
        if library_id:
            url = f"{_base()}/Library/VirtualFolders/Refresh"
        else:
            url = f"{_base()}/Library/Refresh"
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            r = await client.post(url, headers=_headers())
        return r.status_code < 400
    except Exception:
        return False


async def get_virtual_folders() -> list:
    data = await _get("/Library/VirtualFolders")
    if isinstance(data, list):
        return data
    return []


async def recently_added(parent_id: Optional[str] = None, limit: int = 20) -> list:
    params = {"Limit": limit, "Fields": "Overview,Genres", "IncludeItemTypes": "Movie,Series,Episode"}
    if parent_id:
        params["ParentId"] = parent_id
    data = await _get("/Items/Latest", **params)
    if isinstance(data, list):
        return data
    return (data.get("Items") or [])[:limit]


async def now_playing() -> list:
    data = await _get("/Sessions")
    sessions = data if isinstance(data, list) else []
    result = []
    for session in sessions:
        np = session.get("NowPlayingItem")
        if not np:
            continue
        result.append({
            "user": (session.get("UserName") or ""),
            "title": np.get("Name") or "",
            "type": np.get("Type") or "",
            "series": np.get("SeriesName") or "",
            "progress_pct": round(
                (session.get("PlayState", {}).get("PositionTicks", 0) /
                 max(np.get("RunTimeTicks", 1), 1)) * 100, 1
            ),
        })
    return result


def _normalise_title(s: str) -> str:
    import re
    s = s.lower().strip()
    s = re.sub(r"[^\w\s]", "", s)
    return re.sub(r"\s+", " ", s).strip()


async def refresh_library_cache() -> None:
    global _LIBRARY_CACHE, _LIBRARY_LAST_FETCH
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return
    try:
        data = await _get("/Items", IncludeItemTypes="Movie,Series", Recursive=True,
                          Fields="OriginalTitle,ProductionYear", Limit=10000)
        items = data.get("Items") or []
        new_set: set = set()
        for item in items:
            name = item.get("Name") or ""
            year = item.get("ProductionYear")
            orig = item.get("OriginalTitle") or ""
            if name:
                new_set.add(_normalise_title(name))
                if year:
                    new_set.add(_normalise_title(f"{name} {year}"))
            if orig and orig != name:
                new_set.add(_normalise_title(orig))
        async with _LIBRARY_LOCK:
            _LIBRARY_CACHE = new_set
            _LIBRARY_LAST_FETCH = time.time()
        logger.info("Jellyfin library cache: %d titles", len(new_set))
    except Exception as e:
        logger.warning("Library cache refresh failed: %s", e)


async def check_titles(titles: list[str]) -> dict[str, bool]:
    async with _LIBRARY_LOCK:
        cache = _LIBRARY_CACHE
    return {t: _normalise_title(t) in cache for t in titles}
