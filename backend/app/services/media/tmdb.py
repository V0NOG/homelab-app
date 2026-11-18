"""
TMDB search client — movie and TV show lookup for the prepare/process flow.
"""
import asyncio
import logging
import re
import time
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
    if not results:
        # Users often remember a nearby release year. Treat a trailing year as
        # a hint and retry the canonical title instead of returning no movie.
        title_only = re.sub(r"\s*[\[(]?(?:19|20)\d{2}[\])]?\s*$", "", q).strip()
        if title_only and title_only != q:
            data2, dbg2 = await _get("/search/movie", {
                "query": title_only,
                "region": _REGION,
                "include_adult": False,
            })
            return (data2.get("results") or [])[:8], f"{dbg} → title fallback: {dbg2}"
    return results, dbg


async def search_tv(query: str, year: Optional[int] = None) -> tuple[list[dict], str]:
    q = (query or "").strip()
    if not q:
        return [], "empty query"
    params: dict[str, Any] = {"query": q, "include_adult": False}
    if year:
        params["first_air_date_year"] = year
    data, dbg = await _get("/search/tv", params)
    return (data.get("results") or [])[:8], dbg


async def tv_imdb_id(series_id: str) -> str:
    if not re.fullmatch(r"[1-9][0-9]*", series_id):
        return ""
    data, status = await _get(f"/tv/{series_id}/external_ids", {})
    imdb_id = str(data.get("imdb_id") or "") if status == "ok" else ""
    return imdb_id if re.fullmatch(r"tt[0-9]+", imdb_id) else ""


async def search_multi(query: str, limit: int = 8) -> tuple[list[dict], str]:
    q = (query or "").strip()
    if not q:
        return [], "empty query"
    data, dbg = await _get("/search/multi", {"query": q, "include_adult": False, "region": _REGION})
    results = []
    for item in (data.get("results") or []):
        if item.get("media_type") not in {"movie", "tv"}:
            continue
        genre_ids = item.get("genre_ids") or []
        if item.get("media_type") == "tv" and item.get("original_language") == "ja" and 16 in genre_ids:
            item = {**item, "category": "anime"}
        results.append(item)
    return results[: max(1, min(limit, 12))], dbg


async def search_person_credits(query: str, limit: int = 8) -> tuple[list[dict], str]:
    """Resolve an actor/director/writer query to their best movie/TV credits."""
    q = (query or "").strip()
    if not q:
        return [], "empty query"
    people_data, status = await _get("/search/person", {
        "query": q,
        "include_adult": False,
        "region": _REGION,
    })
    people = [person for person in (people_data.get("results") or []) if person.get("id")][:2]
    if not people:
        return [], status
    credits = []
    statuses = [status]
    credit_results = await asyncio.gather(
        *(_get(f"/person/{person['id']}/combined_credits", {}) for person in people)
    )
    for person, (data, credit_status) in zip(people, credit_results):
        statuses.append(credit_status)
        for item in [*(data.get("cast") or []), *(data.get("crew") or [])]:
            if item.get("media_type") not in {"movie", "tv"} or not item.get("id"):
                continue
            credits.append({
                **item,
                "_matched_person": person.get("name") or q,
                "_matched_job": item.get("character") or item.get("job") or item.get("department") or "",
            })
    credits.sort(
        key=lambda item: (
            1 if item.get("media_type") == "movie" else 0,
            0 if str(item.get("_matched_job") or "").casefold().startswith("self") else 1,
            float(item.get("popularity") or 0)
            + min(float(item.get("vote_count") or 0), 5000) / 500
            + (2 if item.get("poster_path") else 0),
        ),
        reverse=True,
    )
    seen: set[tuple[str, int]] = set()
    out = []
    for item in credits:
        ident = (str(item.get("media_type") or ""), int(item.get("id") or 0))
        if ident in seen:
            continue
        seen.add(ident)
        out.append(item)
        if len(out) >= max(1, min(limit, 36)):
            break
    final_status = "ok" if out else next((value for value in statuses if value != "ok"), status)
    return out, final_status


async def _paged(path: str, params: dict[str, Any], limit: int) -> tuple[list[dict], str]:
    """Fetch enough 20-row TMDB pages to fill ``limit`` rows (max 3 pages).

    Discovery rails drop every title already in Jellyfin, so one page often
    left only a handful of cards. Pages are fetched together and de-duplicated.
    """
    limit = max(1, min(int(limit or 1), 60))
    pages = min(3, (limit + 19) // 20)
    results = await asyncio.gather(*(_get(path, {**params, "page": page}) for page in range(1, pages + 1)))
    rows: list[dict] = []
    seen: set[Any] = set()
    status = results[0][1] if results else "ok"
    for data, dbg in results:
        if dbg != "ok":
            continue
        status = "ok"
        for row in data.get("results") or []:
            key = (row.get("media_type"), row.get("id"))
            if key in seen:
                continue
            seen.add(key)
            rows.append(row)
    return rows[:limit], status


async def trending(media_type: str = "all", time_window: str = "week", limit: int = 12) -> tuple[list[dict], str]:
    media_type = media_type if media_type in {"all", "movie", "tv"} else "all"
    time_window = time_window if time_window in {"day", "week"} else "week"
    rows, dbg = await _paged(f"/trending/{media_type}/{time_window}", {}, limit)
    if media_type != "all":
        rows = [{**row, "media_type": row.get("media_type") or media_type} for row in rows]
    return rows, dbg


async def popular(media_type: str = "movie", limit: int = 12) -> tuple[list[dict], str]:
    media_type = media_type if media_type in {"movie", "tv"} else "movie"
    rows, dbg = await _paged(f"/{media_type}/popular", {"region": _REGION, "include_adult": False}, limit)
    return [{**row, "media_type": media_type} for row in rows], dbg


async def top_rated(media_type: str = "movie", limit: int = 12) -> tuple[list[dict], str]:
    media_type = media_type if media_type in {"movie", "tv"} else "movie"
    rows, dbg = await _paged(f"/{media_type}/top_rated", {"region": _REGION}, limit)
    return [{**row, "media_type": media_type} for row in rows], dbg


async def discover_anime(limit: int = 16) -> tuple[list[dict], str]:
    rows, dbg = await _paged("/discover/tv", {
        "include_adult": False,
        "sort_by": "popularity.desc",
        "with_genres": "16",
        "with_original_language": "ja",
    }, limit)
    return [{**item, "media_type": "tv", "category": "anime"} for item in rows], dbg


_GENRE_CACHE: dict[str, tuple[float, list[dict]]] = {}
_GENRE_TTL = 24 * 3600
ANIMATION_GENRE = 16
BROWSE_SORTS = ("popular", "trending", "top", "new")


async def genres(media_type: str = "movie") -> tuple[list[dict], str]:
    """TMDB genre list for movies or TV, cached for a day."""
    media_type = "tv" if media_type in {"tv", "anime", "series"} else "movie"
    cached = _GENRE_CACHE.get(media_type)
    now = time.time()
    if cached and now - cached[0] < _GENRE_TTL:
        return cached[1], "ok"
    data, dbg = await _get(f"/genre/{media_type}/list", {})
    rows = [
        {"id": int(g["id"]), "name": str(g.get("name") or "").strip()}
        for g in (data.get("genres") or [])
        if g.get("id") and g.get("name")
    ]
    if dbg == "ok" and rows:
        _GENRE_CACHE[media_type] = (now, rows)
    return rows, dbg


async def browse(kind: str = "movie", sort: str = "popular", genre: int = 0, page: int = 1) -> tuple[list[dict], int, str]:
    """One page (20 rows) of a browse catalogue: movies, TV, anime or everything.

    Returns ``(rows, total_pages, status)``. Every row carries ``media_type``
    and anime rows also ``category: "anime"``.
    """
    kind = kind if kind in {"movie", "tv", "anime", "all"} else "movie"
    sort = sort if sort in BROWSE_SORTS else "popular"
    page = max(1, min(int(page or 1), 500))
    genre = int(genre or 0)
    if kind == "all" or (sort == "trending" and kind != "anime"):
        media = "all" if kind == "all" else kind
        data, dbg = await _get(f"/trending/{media}/week", {"page": page})
        rows = [
            {**row, "media_type": row.get("media_type") or media}
            for row in (data.get("results") or [])
            if (row.get("media_type") or media) in {"movie", "tv"}
        ]
        if genre:
            rows = [row for row in rows if genre in (row.get("genre_ids") or [])]
        return rows, int(data.get("total_pages") or 0), dbg

    media = "movie" if kind == "movie" else "tv"
    date_key = "primary_release_date" if media == "movie" else "first_air_date"
    params: dict[str, Any] = {"include_adult": False, "page": page}
    if sort == "top":
        params.update({"sort_by": "vote_average.desc", "vote_count.gte": 400 if media == "movie" else 150})
    elif sort == "new":
        params.update({
            "sort_by": f"{date_key}.desc",
            f"{date_key}.lte": time.strftime("%Y-%m-%d"),
            "vote_count.gte": 25 if media == "movie" else 10,
        })
    else:  # popular (and trending anime: TMDB has no anime trending feed)
        params["sort_by"] = "popularity.desc"
        if media == "movie":
            params["region"] = _REGION
    genre_ids = [str(ANIMATION_GENRE)] if kind == "anime" else []
    if genre and str(genre) not in genre_ids:
        genre_ids.append(str(genre))
    if genre_ids:
        params["with_genres"] = ",".join(genre_ids)
    if kind == "anime":
        params["with_original_language"] = "ja"
    elif media == "tv" and not genre:
        # Keep the TV catalogue about series, not talk shows and news.
        params["without_genres"] = "10763,10767"
    data, dbg = await _get(f"/discover/{media}", params)
    rows = [{**row, "media_type": media} for row in (data.get("results") or [])]
    if kind == "anime":
        rows = [{**row, "category": "anime"} for row in rows]
    return rows, int(data.get("total_pages") or 0), dbg


async def related(media_type: str, tmdb_id: int, relation: str = "recommendations", limit: int = 16) -> tuple[list[dict], str]:
    media_type = media_type if media_type in {"movie", "tv"} else ""
    relation = relation if relation in {"recommendations", "similar"} else "recommendations"
    if not media_type or not tmdb_id:
        return [], "invalid seed"
    data, dbg = await _get(f"/{media_type}/{tmdb_id}/{relation}", {"region": _REGION})
    items = [{**item, "media_type": media_type} for item in (data.get("results") or [])]
    return items[: max(1, min(limit, 20))], dbg


async def details(media_type: str, tmdb_id: int) -> tuple[dict, str]:
    media_type = "tv" if media_type in {"tv", "anime", "series"} else media_type
    if media_type not in {"movie", "tv"} or not tmdb_id:
        return {}, "invalid media"
    return await _get(f"/{media_type}/{tmdb_id}", {"region": _REGION})


async def season_details(tmdb_id: int, season_number: int) -> tuple[dict, str]:
    if not tmdb_id or season_number < 0:
        return {}, "invalid season"
    return await _get(f"/tv/{tmdb_id}/season/{season_number}", {})


def poster_url(path: str, size: str = "w342") -> str:
    path = (path or "").strip()
    if not path.startswith("/"):
        return ""
    size = size if size in {"w185", "w342", "w500", "w780"} else "w342"
    return f"https://image.tmdb.org/t/p/{size}{path}"


def backdrop_url(path: str, size: str = "w1280") -> str:
    path = (path or "").strip()
    if not path.startswith("/"):
        return ""
    size = size if size in {"w780", "w1280", "original"} else "w1280"
    return f"https://image.tmdb.org/t/p/{size}{path}"


def movie_label(m: dict) -> str:
    title = (m.get("title") or "").strip()
    year = (m.get("release_date") or "")[:4]
    return f"{title} ({year})".strip() if year else title


def tv_label(t: dict) -> str:
    name = (t.get("name") or "").strip()
    year = (t.get("first_air_date") or "")[:4]
    return f"{name} ({year})".strip() if year else name
