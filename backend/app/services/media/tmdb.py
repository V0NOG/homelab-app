"""
TMDB search client — movie and TV show lookup for the prepare/process flow.
"""
import logging
from typing import Any, Optional

import httpx

from app.config import get_settings

logger = logging.getLogger("services.tmdb")

_BASE = "https://api.themoviedb.org/3"
_LANGUAGE = "en-US"
_REGION = "US"


async def _get(path: str, params: dict[str, Any]) -> tuple[dict, str]:
    settings = get_settings()
    if not settings.tmdb_api_key:
        return {}, "TMDB_API_KEY not set"
    p = {**params, "api_key": settings.tmdb_api_key, "language": _LANGUAGE}
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
            r = await client.get(f"{_BASE}{path}", params=p)
        if r.status_code >= 400:
            return {}, f"TMDB HTTP {r.status_code}"
        return r.json() or {}, "ok"
    except Exception as e:
        return {}, f"TMDB error: {type(e).__name__}"


async def search_movie(query: str, year: Optional[int] = None) -> tuple[list[dict], str]:
    q = (query or "").strip()
    if not q:
        return [], "empty query"
    params: dict[str, Any] = {"query": q, "region": _REGION, "include_adult": False}
    if year:
        params["year"] = year
    data, dbg = await _get("/search/movie", params)
    results = (data.get("results") or [])[:8]
    if not results and year:
        # Retry without year constraint
        data2, dbg2 = await _get("/search/movie", {"query": q, "region": _REGION, "include_adult": False})
        return (data2.get("results") or [])[:8], f"{dbg} → fallback: {dbg2}"
    return results, dbg


async def search_tv(query: str) -> tuple[list[dict], str]:
    q = (query or "").strip()
    if not q:
        return [], "empty query"
    data, dbg = await _get("/search/tv", {"query": q, "include_adult": False})
    return (data.get("results") or [])[:8], dbg


def movie_label(m: dict) -> str:
    title = (m.get("title") or "").strip()
    year = (m.get("release_date") or "")[:4]
    return f"{title} ({year})".strip() if year else title


def tv_label(t: dict) -> str:
    name = (t.get("name") or "").strip()
    year = (t.get("first_air_date") or "")[:4]
    return f"{name} ({year})".strip() if year else name
