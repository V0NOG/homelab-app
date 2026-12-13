"""
/api/v1/torrents/*

Search + browse (Phase 2):
  GET  /search?q=...&source=all|piratebay|1337x|nyaa&category=...&page=1
  GET  /trending?source=piratebay&category=...
  GET  /top?source=piratebay&category=...
  GET  /sources

Download management (Phase 3):
  POST   /download
  GET    /queue
  POST   /queue/{id}/cancel
  POST   /queue/{id}/retry
  DELETE /queue/{id}
  GET    /prepare/{id}
  POST   /process
"""
import asyncio
import errno
import json
import logging
import re
import secrets
import shutil
import tempfile
import time
import unicodedata
import os
import httpx
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_auth
from app.config import get_settings
from app.services import activity as activity_service
from app.services import events
from app.services import user_lists
from app.services.books import recommendations as book_recommendations
from app.services.books import activity as book_activity
from app.services.media import audiobookshelf, jellyfin, navidrome, tmdb
from app.services.torrent import queue as dl_queue
from app.services.torrent.sources import all_sources, get_source
from app.routers import activity as activity_router

logger = logging.getLogger("routers.torrents")
router = APIRouter()
_RECOMMENDATIONS_CACHE: dict[str, object] = {"payload": None, "ts": 0.0}
_RECOMMENDATIONS_INFLIGHT: dict[str, asyncio.Task] = {}
_RECOMMENDATIONS_TTL_SECONDS = 30 * 60

_SOURCE_TIMEOUTS = {
    "audiobookbay": 45.0,
    "1337x": 30.0,
}
_ALL_SOURCE_TIMEOUTS = {
    "audiobookbay": 30.0,
    "1337x": 20.0,
}
_FAST_ALL_SOURCES_BY_CATEGORY = {
    "all": ("piratebay", "nyaa"),
    "anime": ("nyaa", "piratebay"),
    "movies": ("piratebay",),
    "tv": ("piratebay",),
    "music": ("piratebay",),
    "books": ("piratebay",),
    "ebooks": ("piratebay",),
    "audiobooks": ("audiobookbay", "piratebay", "1337x"),
}
_DEEP_ALL_SOURCES_BY_CATEGORY = {
    "all": ("piratebay", "1337x", "nyaa"),
    "anime": ("nyaa", "piratebay", "1337x"),
    "movies": ("piratebay", "1337x"),
    "tv": ("piratebay", "1337x"),
    "music": ("piratebay", "1337x"),
    "books": ("piratebay", "1337x"),
    "ebooks": ("piratebay", "1337x"),
    "audiobooks": ("audiobookbay", "piratebay", "1337x"),
}

_ALLOWED_VIDEO_EXT = {".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".ts", ".m2ts"}
_ALLOWED_AUDIO_EXT = {".mp3", ".flac", ".ogg", ".aac", ".m4a", ".m4b", ".aax", ".opus", ".wma", ".wav"}
_ALLOWED_SUB_EXT   = {".srt", ".ass", ".ssa", ".sub", ".vtt"}
_ALLOWED_BOOK_EXT  = {".epub", ".pdf", ".mobi", ".azw", ".azw3", ".djvu", ".fb2", ".txt", ".html", ".htm", ".doc", ".docx", ".rtf", ".cbz", ".cbr"}
_ALLOWED_BOOK_SIDECAR_EXT = {".jpg", ".jpeg", ".png", ".webp", ".opf", ".xml", ".nfo"}
_JUNK_EXT = {".nfo", ".txt", ".sfv", ".md5", ".jpg", ".png", ".url", ".torrent"}
_JUNK_HINTS = {"sample", "rarbg", "eztv", "yify", "ettv", "mkvcage"}
# Loose text that rides along with releases ("Visit XYZ.txt", "Downloaded
# from.html"). Only a real ebook when the torrent has nothing else to keep.
_TEXT_SIDE_EXT = {".txt", ".html", ".htm", ".rtf"}
_FORBIDDEN_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def _safe_title(t: str, max_len: int = 120) -> str:
    t = unicodedata.normalize("NFKC", (t or "").strip())
    t = _FORBIDDEN_RE.sub(" ", t)
    return " ".join(t.split()).rstrip(" .")[:max_len] or "untitled"


def _clean_title(title: str) -> str:
    """Strip torrent release artifacts: group tags, season markers, quality markers."""
    t = (title or "").strip()
    # Remove bracket/paren groups first: [Fansub Group], [English Dub], (2022), etc.
    t = re.sub(r'\[[^\]]*\]|\([^)]*\)', ' ', t)
    # Normalise separators to spaces BEFORE regex cuts (dots are common in torrent names)
    t = t.replace('.', ' ').replace('_', ' ')
    t = ' '.join(t.split())  # collapse whitespace
    # Cut everything from season/episode marker onwards: S01, S01E01, Season 1
    t = re.sub(r'\s+S\d{1,2}(?:E\d{1,3}(?:v\d+)?)?\b.*', '', t, flags=re.I)
    t = re.sub(r'\s+(?:Complete\s+)?Seasons?\s*\d+.*', '', t, flags=re.I)
    # Cut from quality/codec markers onwards
    t = re.sub(
        r'\s+(1080p|720p|480p|2160p|4k|hdr|dv|dolby|bluray|blu-ray|bdrip|web[-\s]?dl|webrip|'
        r'hdtv|x264|x265|h264|h265|hevc|avc|aac|dts|ac3|mp3|flac|remux|proper|repack|'
        r'extended|theatrical|unrated|dual\s*audio|multi)\b.*',
        '', t, flags=re.I,
    )
    # Strip release group suffix (e.g. "Title - GROUP" after everything else removed)
    t = re.sub(r'\s*-\s*\S+$', '', t)
    return ' '.join(t.split()).strip()


def _clean_for_search(title: str) -> str:
    """Light cleaner used as search query — also strips years for broader matching."""
    t = re.sub(r"\b(19|20)\d{2}\b", "", title)
    t = re.sub(r"\b(1080p|720p|2160p|4k|hdr|dv|bluray|web[-\s]?dl|webrip|hdtv|x264|x265|hevc|aac|dts|atmos)\b", "", t, flags=re.I)
    return " ".join(t.replace(".", " ").replace("_", " ").replace("-", " ").split()).strip() or title


def _recommendation_media_type(item: dict) -> str:
    if str(item.get("category") or "").strip().lower() == "anime":
        return "anime"
    mt = (item.get("media_type") or "").strip()
    if mt in {"movie", "tv"}:
        return mt
    if item.get("title"):
        return "movie"
    return "tv"


def _recommendation_title(item: dict) -> str:
    return (item.get("title") or item.get("name") or "").strip()


def _recommendation_year(item: dict) -> str:
    date = item.get("release_date") or item.get("first_air_date") or ""
    return str(date)[:4] if date else ""


def _recommendation_search_query(item: dict) -> str:
    title = _recommendation_title(item)
    year = _recommendation_year(item)
    if year and _recommendation_media_type(item) == "movie":
        return f"{title} {year}".strip()
    return title


async def _torrent_recommendation_section(
    section_id: str,
    title: str,
    reason: str,
    items: list[dict],
    *,
    media_type: str = "",
    limit: int = 8,
) -> dict:
    candidates: list[dict] = []
    seen: set[str] = set()
    for item in items:
        kind = media_type or _recommendation_media_type(item)
        if kind not in {"movie", "tv", "anime"}:
            continue
        name = _recommendation_title(item)
        if not name:
            continue
        year = _recommendation_year(item)
        key = jellyfin._normalise_title(f"{name} {year}" if year else name)
        if key in seen:
            continue
        seen.add(key)
        candidates.append({**item, "_kind": kind, "_name": name, "_year": year, "_key": key})

    availability = await jellyfin.check_titles([
        f"{item['_name']} {item['_year']}".strip() if item["_year"] else item["_name"]
        for item in candidates
    ])

    public: list[dict] = []
    for item in candidates:
        search_query = _recommendation_search_query(item)
        if availability.get(search_query) or availability.get(item["_name"]):
            continue
        kind = item["_kind"]
        public.append({
            "id": f"{kind}-{item.get('id')}",
            "tmdbId": item.get("id"),
            "type": kind,
            "title": item["_name"],
            "year": item["_year"],
            "overview": (item.get("overview") or "").strip()[:260],
            "posterUrl": tmdb.poster_url(item.get("poster_path") or ""),
            "rating": round(float(item.get("vote_average") or 0), 1) if item.get("vote_average") is not None else 0,
            "reason": reason,
            "libraryStatus": "missing",
            "category": "movies" if kind == "movie" else ("anime" if kind == "anime" else "tv"),
            "searchQuery": search_query,
        })
        if len(public) >= limit:
            break

    return {"id": section_id, "title": title, "reason": reason, "items": public}


def _public_seed(item: dict) -> dict:
    kind = _recommendation_media_type(item)
    title = _recommendation_title(item)
    year = _recommendation_year(item)
    return {
        "id": f"{kind}-{item.get('id')}",
        "tmdbId": item.get("id"),
        "type": kind,
        "title": title,
        "originalTitle": (item.get("original_title") or "").strip(),
        "originalName": (item.get("original_name") or "").strip(),
        "popularity": float(item.get("popularity") or 0),
        "year": year,
        "posterUrl": tmdb.poster_url(item.get("poster_path") or "", "w185"),
        "overview": (item.get("overview") or "").strip()[:220],
        "label": f"{title} ({year})" if year else title,
        "matchReason": (
            f"{item.get('_matched_person')}"
            + (f" · {item.get('_matched_job')}" if item.get("_matched_job") else "")
            if item.get("_matched_person")
            else ""
        ),
    }


async def _seed_recommendations(seed: dict) -> dict:
    kind = (seed.get("type") or seed.get("media_type") or "").strip()
    try:
        tmdb_id = int(seed.get("tmdbId") or seed.get("id") or 0)
    except Exception:
        tmdb_id = 0
    title = str(seed.get("title") or seed.get("name") or "").strip()
    if kind == "anime":
        kind = "tv"
    if kind not in {"movie", "tv"} or not tmdb_id:
        raise HTTPException(status_code=400, detail="Choose a movie or TV show first")

    recommended, rec_status = await tmdb.related(kind, tmdb_id, "recommendations", limit=32)
    similar, sim_status = await tmdb.related(kind, tmdb_id, "similar", limit=32)
    section_title = f"Because You Picked {title}" if title else "Similar Picks"
    sections: list[dict] = []
    errors: list[dict] = []
    if rec_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "seed-recommended",
            section_title,
            "Similar to your selected title",
            recommended,
            media_type=kind,
            limit=16,
        ))
    else:
        errors.append({"scope": "seed_recommended", "message": rec_status})
    if sim_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "seed-similar",
            "More Like This",
            "TMDB similar titles",
            similar,
            media_type=kind,
            limit=16,
        ))
    else:
        errors.append({"scope": "seed_similar", "message": sim_status})

    return {
        "seed": {
            "id": f"{kind}-{tmdb_id}",
            "tmdbId": tmdb_id,
            "type": kind,
            "title": title,
            "year": str(seed.get("year") or ""),
            "posterUrl": str(seed.get("posterUrl") or ""),
        },
        "sections": [section for section in sections if section.get("items")],
        "provider": {
            "id": "tmdb",
            "available": bool(sections),
            "message": "TMDB similar recommendations" if sections else "No similar titles found",
        },
        "errors": errors,
    }


async def _tailored_torrent_section(owner: str, limit: int = 16) -> dict | None:
    if not owner:
        return None
    try:
        seeds = user_lists.list_items(owner, "torrents", limit=8)
    except Exception:
        seeds = []
    if not seeds:
        return None

    related_items: list[dict] = []
    seen_ids: set[str] = set()
    for seed in seeds[:4]:
        title = str(seed.get("title") or seed.get("searchQuery") or "").strip()
        if not title:
            continue
        tmdb_id = 0
        kind = str(seed.get("type") or "").strip()
        try:
            tmdb_id = int(seed.get("tmdbId") or 0)
        except Exception:
            tmdb_id = 0
        if not tmdb_id or kind not in {"movie", "tv"}:
            found, status = await tmdb.search_multi(title, limit=1)
            if status != "ok" or not found:
                continue
            match = found[0]
            kind = _recommendation_media_type(match)
            try:
                tmdb_id = int(match.get("id") or 0)
            except Exception:
                tmdb_id = 0
        if kind not in {"movie", "tv"} or not tmdb_id:
            continue
        recommended, status = await tmdb.related(kind, tmdb_id, "recommendations", limit=16)
        if status != "ok":
            recommended, status = await tmdb.related(kind, tmdb_id, "similar", limit=16)
        if status != "ok":
            continue
        for item in recommended:
            key = f"{_recommendation_media_type(item)}:{item.get('id')}"
            if key in seen_ids:
                continue
            seen_ids.add(key)
            related_items.append(item)
            if len(related_items) >= limit * 2:
                break
        if len(related_items) >= limit * 2:
            break

    if not related_items:
        return None
    section = await _torrent_recommendation_section(
        "tailored",
        "Based on Your Lists",
        "Similar to titles you saved",
        related_items,
        limit=limit,
    )
    return section if section.get("items") else None


async def _personalized_torrent_sections(
    owner: str,
    *,
    jellyfin_id: str = "",
    requester: str = "",
    limit: int = 12,
) -> list[dict]:
    """Build separate movie/TV/anime rails from this user's real activity."""
    seeds: list[dict] = []
    try:
        seeds.extend({**item, "source": item.get("source") or "pimedia_list"}
                     for item in user_lists.list_items(owner, "torrents", limit=18))
    except Exception:
        pass
    if jellyfin_id:
        played, favorites = await asyncio.gather(
            jellyfin.played_items(jellyfin_id, limit=30),
            jellyfin.favorite_items(jellyfin_id, limit=30),
        )
        seeds.extend(played)
        seeds.extend(favorites)

    identities = {str(value).strip() for value in (owner, requester, jellyfin_id) if str(value).strip()}
    for item in [*dl_queue.all_items("all"), *dl_queue.all_items("archived")]:
        requesters = {
            str(value).strip()
            for value in (item.get("requested_by_users") or [item.get("requested_by")])
            if str(value or "").strip()
        }
        if not identities.intersection(requesters):
            continue
        category = str(item.get("category") or "").lower()
        if category not in {"movie", "movies", "tv", "anime"}:
            continue
        seeds.append({
            "title": _clean_title(str(item.get("media_title") or item.get("title") or item.get("name") or "")),
            "type": "anime" if category == "anime" else ("movie" if category in {"movie", "movies"} else "tv"),
            "year": item.get("year") or "",
            "source": "pimedia_download",
        })

    signal_buckets: dict[str, list[dict]] = {}
    for seed in seeds:
        signal_buckets.setdefault(str(seed.get("source") or "other"), []).append(seed)
    balanced_seeds: list[dict] = []
    source_order = ["jellyfin_history", "jellyfin_favorite", "pimedia_download", "pimedia_list", "other"]
    source_order.extend(source for source in signal_buckets if source not in source_order)
    for index in range(max((len(bucket) for bucket in signal_buckets.values()), default=0)):
        for source in source_order:
            bucket = signal_buckets.get(source) or []
            if index < len(bucket):
                balanced_seeds.append(bucket[index])

    unique_by_kind: dict[str, list[dict]] = {"movie": [], "tv": [], "anime": []}
    seen: set[str] = set()
    for seed in balanced_seeds:
        title = str(seed.get("title") or seed.get("name") or "").strip()
        if not title:
            continue
        kind = str(seed.get("type") or seed.get("media_type") or seed.get("category") or "").lower()
        if kind in {"series", "show"}:
            kind = "tv"
        genres = {str(value).strip().lower() for value in (seed.get("genres") or [])}
        if kind == "tv" and genres.intersection({"anime", "animation"}):
            kind = "anime"
        if kind not in {"movie", "tv", "anime"}:
            kind = "anime" if genres.intersection({"anime", "animation"}) else "movie"
        key = f"{kind}:{jellyfin._normalise_title(title)}"
        if key in seen:
            continue
        seen.add(key)
        if len(unique_by_kind[kind]) < 5:
            unique_by_kind[kind].append({**seed, "title": title, "type": kind})

    # Preserve variety: no single media kind or first activity source should
    # consume the whole recommendation build.
    unique: list[dict] = []
    for index in range(5):
        for kind in ("tv", "movie", "anime"):
            if index < len(unique_by_kind[kind]):
                unique.append(unique_by_kind[kind][index])

    anime_fallback_task: asyncio.Task | None = None

    async def related_for(seed: dict) -> tuple[str, str, list[dict]]:
        nonlocal anime_fallback_task
        kind = seed["type"]
        lookup_kind = "tv" if kind == "anime" else kind
        try:
            tmdb_id = int(seed.get("tmdbId") or seed.get("tmdb_id") or 0)
        except Exception:
            tmdb_id = 0
        if not tmdb_id:
            found, status = await tmdb.search_multi(seed["title"], limit=8)
            if status != "ok":
                return kind, seed["title"], []
            match = next((row for row in found if _recommendation_media_type(row) == lookup_kind), None)
            match = match or (found[0] if found else None)
            try:
                tmdb_id = int((match or {}).get("id") or 0)
            except Exception:
                tmdb_id = 0
        if not tmdb_id:
            return kind, seed["title"], []
        rows, status = await tmdb.related(lookup_kind, tmdb_id, "recommendations", limit=24)
        if status != "ok" or not rows:
            rows, status = await tmdb.related(lookup_kind, tmdb_id, "similar", limit=24)
        if kind == "anime" and status == "ok":
            rows = [
                row for row in rows
                if str(row.get("original_language") or "").lower() == "ja"
                and 16 in (row.get("genre_ids") or [])
            ]
            if len(rows) < limit:
                if anime_fallback_task is None:
                    anime_fallback_task = asyncio.create_task(tmdb.discover_anime(limit=limit))
                fallback, fallback_status = await anime_fallback_task
                if fallback_status == "ok":
                    used = {int(row.get("id") or 0) for row in rows}
                    rows.extend(row for row in fallback if int(row.get("id") or 0) not in used)
        return kind, seed["title"], rows if status == "ok" else []

    resolved = await asyncio.gather(*(related_for(seed) for seed in unique[:12])) if unique else []
    grouped_batches: dict[str, list[list[dict]]] = {"movie": [], "tv": [], "anime": []}
    for kind, title, rows in resolved:
        if rows:
            grouped_batches[kind].append(rows)

    grouped: dict[str, list[dict]] = {"movie": [], "tv": [], "anime": []}
    for kind, batches in grouped_batches.items():
        # Round-robin related titles from every user signal. Previously the
        # first seed could fill all 12 cards before later history was used.
        for row_index in range(max((len(batch) for batch in batches), default=0)):
            for batch in batches:
                if row_index < len(batch):
                    grouped[kind].append(batch[row_index])

    sections: list[dict] = []
    for kind, section_id, fallback_title in (
        ("tv", "personal-tv", "TV picked for you"),
        ("movie", "personal-movie", "Movies picked for you"),
        ("anime", "personal-anime", "Anime picked for you"),
    ):
        if not grouped[kind]:
            continue
        title = {
            "tv": "TV shaped by everything you watch and save",
            "movie": "Movies across your complete taste profile",
            "anime": "Anime from your watched, liked and downloaded series",
        }[kind]
        section = await _torrent_recommendation_section(
            section_id,
            title or fallback_title,
            "Blended from your Jellyfin watches and likes, Atrium lists and download history",
            grouped[kind],
            media_type=kind,
            limit=limit,
        )
        if section.get("items"):
            sections.append(section)
    return sections


_DISCOVER_RAIL_LIMIT = 30


async def _build_torrent_recommendations(
    refresh: bool = False,
    owner: str = "",
    jellyfin_id: str = "",
    requester: str = "",
) -> dict:
    now = time.time()
    payload_key = f"payload:v2:{owner}" if owner else "payload"
    ts_key = f"ts:v2:{owner}" if owner else "ts"
    cached = _RECOMMENDATIONS_CACHE.get(payload_key)
    if not refresh and isinstance(cached, dict) and now - float(_RECOMMENDATIONS_CACHE.get(ts_key) or 0) < _RECOMMENDATIONS_TTL_SECONDS:
        return cached

    if now - getattr(jellyfin, "_LIBRARY_LAST_FETCH", 0.0) > getattr(jellyfin, "_LIBRARY_TTL", 3600.0):
        await jellyfin.refresh_library_cache()

    sections: list[dict] = []
    errors: list[dict] = []
    prefs = activity_service.recommendation_preferences(owner) if owner else activity_service.DEFAULT_RECOMMENDATION_PREFS
    saved_titles = {
        str(item.get("title") or "").casefold()
        for item in user_lists.list_items(owner, "torrents", limit=200)
        if owner and item.get("title")
    }
    (
        personalized,
        tailored,
        (trending_items, trending_status),
        (movie_items, movie_status),
        (tv_items, tv_status),
        (anime_items, anime_status),
        (top_movie_items, top_movie_status),
        (top_tv_items, top_tv_status),
    ) = await asyncio.gather(
        _personalized_torrent_sections(owner, jellyfin_id=jellyfin_id, requester=requester, limit=_DISCOVER_RAIL_LIMIT),
        _tailored_torrent_section(owner, limit=_DISCOVER_RAIL_LIMIT),
        # Up to three TMDB pages per rail: titles already in Jellyfin are
        # dropped, and a single page often left only two or three cards.
        tmdb.trending("all", "week", limit=60),
        tmdb.popular("movie", limit=60),
        tmdb.popular("tv", limit=60),
        tmdb.discover_anime(limit=60),
        tmdb.top_rated("movie", limit=60),
        tmdb.top_rated("tv", limit=60),
    )
    if tailored:
        sections.append(tailored)
    sections.extend(personalized)

    if trending_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "trending",
            "Trending Now",
            "Popular this week",
            trending_items,
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "trending", "message": trending_status})
    if movie_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "movies",
            "Movies You Might Add",
            "Popular movies not found in Jellyfin",
            movie_items,
            media_type="movie",
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "movies", "message": movie_status})
    if tv_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "tv",
            "TV Shows You Might Add",
            "Popular shows not found in Jellyfin",
            tv_items,
            media_type="tv",
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "tv", "message": tv_status})
    if anime_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "anime",
            "Anime Recommendations",
            "Anime worth adding",
            anime_items,
            media_type="anime",
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "anime", "message": anime_status})
    if top_movie_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "top-movies",
            "Acclaimed Movies",
            "Highest rated films you don't have yet",
            top_movie_items,
            media_type="movie",
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "top-movies", "message": top_movie_status})
    if top_tv_status == "ok":
        sections.append(await _torrent_recommendation_section(
            "top-tv",
            "Acclaimed TV",
            "Highest rated series you don't have yet",
            top_tv_items,
            media_type="tv",
            limit=_DISCOVER_RAIL_LIMIT,
        ))
    else:
        errors.append({"scope": "top-tv", "message": top_tv_status})

    filtered_sections = []
    for section in sections:
        items = [
            item for item in section.get("items", [])
            if not (prefs.get("hide_seen") and str(item.get("title") or "").casefold() in saved_titles)
        ]
        if items:
            filtered_sections.append({**section, "items": items})

    payload = {
        "sections": filtered_sections,
        "provider": {
            "id": "tmdb",
            "available": bool(filtered_sections),
            "message": "TMDB recommendations" if filtered_sections else "TMDB recommendations unavailable",
        },
        "cache": {"ttl_seconds": _RECOMMENDATIONS_TTL_SECONDS, "generated_at": now},
        "errors": errors,
    }
    _RECOMMENDATIONS_CACHE[payload_key] = payload
    _RECOMMENDATIONS_CACHE[ts_key] = now
    return payload


async def _torrent_recommendations_payload(
    refresh: bool = False,
    owner: str = "",
    jellyfin_id: str = "",
    requester: str = "",
) -> dict:
    """Share one recommendation build between overlapping requests per user."""
    key = owner or "__default__"
    task = _RECOMMENDATIONS_INFLIGHT.get(key)
    if task is None or task.done():
        identity_args = {}
        if jellyfin_id:
            identity_args["jellyfin_id"] = jellyfin_id
        if requester:
            identity_args["requester"] = requester
        task = asyncio.create_task(_build_torrent_recommendations(refresh=refresh, owner=owner, **identity_args))
        _RECOMMENDATIONS_INFLIGHT[key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if task.done() and _RECOMMENDATIONS_INFLIGHT.get(key) is task:
            _RECOMMENDATIONS_INFLIGHT.pop(key, None)


def _extract_year(title: str) -> Optional[int]:
    m = re.search(r"\b(19\d{2}|20\d{2})\b", title or "")
    return int(m.group(1)) if m else None


def _valid_release_year(year: int | str | None) -> Optional[int]:
    try:
        value = int(year or 0)
    except Exception:
        return None
    current_year = time.localtime().tm_year
    if 1900 <= value <= current_year + 2:
        return value
    return None


def _split_title_year(title: str, fallback_year: int | str | None = None) -> tuple[str, Optional[int]]:
    """Separate a release year from a movie/show title.

    Handles common torrent/review cases like "Title 2026", "Title (2026)",
    and "Title [2026]" while avoiding far-future title years such as
    "Blade Runner 2049".
    """
    text = " ".join(str(title or "").replace("_", " ").split()).strip()
    year = _valid_release_year(fallback_year)
    if not text:
        return "", year

    patterns = [
        r"^(?P<title>.+?)\s*[\(\[](?P<year>19\d{2}|20\d{2})[\)\]]\s*$",
        r"^(?P<title>.+?)\s+(?P<year>19\d{2}|20\d{2})\s*$",
    ]
    for pattern in patterns:
        match = re.match(pattern, text)
        if not match:
            continue
        found_year = _valid_release_year(match.group("year"))
        if not found_year:
            continue
        clean = match.group("title").strip(" .-_")
        if clean:
            return clean, year or found_year
    return text, year


_SEASON_EP_RE = re.compile(r"\bS(\d{1,2})E(\d{1,3})(?:v\d+)?\b", re.I)
_SEASON_X_EP_RE = re.compile(r"\b(\d{1,2})x(\d{1,3})(?:v\d+)?\b", re.I)
_EPISODE_RANGE_RE = re.compile(r"\b(?:S(\d{1,2})E|(\d{1,2})x)(\d{1,3})(?:v\d+)?((?:(?:[-–]E?|E)\d{1,3})+)\b", re.I)
_ANIME_BONUS_RE = re.compile(r"\b(?:NCOP|NCED|creditless(?: opening| ending)?)(?:[ ._-]*\d{1,2})?\b", re.I)
_SEASON_WORD_RE = re.compile(r"\bSeason[\s._-]*(\d{1,2})\b", re.I)
_SEASON_BARE_RE = re.compile(r"\bS(\d{1,2})\b", re.I)
_SEASON_DIR_RE = re.compile(r"^(?:Season[\s._-]*|S)(\d{1,2})$", re.I)
_SEASON_TAG_RE = re.compile(r"[\[(]Season[\s._-]*(\d{1,2})[\])]", re.I)
_TV_PROVIDER_TAG_RE = re.compile(r"\[(tmdbid|tvdbid|imdbid)[-=]([a-z0-9]+)\]", re.I)


def _tv_filename(rel: str) -> str:
    return (rel or "").replace("\\", "/").rsplit("/", 1)[-1].replace("_", " ")


def _folder_seasons(rel: str) -> set[int]:
    seasons = set()
    for folder in (rel or "").replace("\\", "/").split("/")[:-1]:
        token = folder.strip()
        title = token.split("[", 1)[0].rstrip()
        if title.casefold() == "specials":
            seasons.add(0)
        match = _SEASON_DIR_RE.fullmatch(title)
        if match:
            seasons.add(int(match.group(1)))
        seasons.update(int(marker.group(1)) for marker in _SEASON_TAG_RE.finditer(token))
    return seasons


def _filename_seasons(rel: str) -> set[int]:
    name = _tv_filename(rel)
    return {int(match.group(1)) for pattern in (_SEASON_EP_RE, _SEASON_X_EP_RE, _SEASON_WORD_RE, _SEASON_BARE_RE)
            for match in pattern.finditer(name)}


def _season_from_rel(rel: str) -> Optional[int]:
    """Use the filename's season, or a uniquely identified season folder."""
    seasons = _filename_seasons(rel) or _folder_seasons(rel)
    return next(iter(seasons)) if len(seasons) == 1 else None


def _episode_from_rel(rel: str) -> tuple[Optional[int], Optional[int]]:
    match = _SEASON_EP_RE.search(_tv_filename(rel))
    return (int(match.group(1)), int(match.group(2))) if match else (None, None)


def _numbered_episodes(rel: str) -> set[tuple[int, int]]:
    name = _tv_filename(rel)
    episodes = {(int(match.group(1)), int(match.group(2)))
                for pattern in (_SEASON_EP_RE, _SEASON_X_EP_RE) for match in pattern.finditer(name)}
    for match in _EPISODE_RANGE_RE.finditer(name):
        season = int(match.group(1) or match.group(2))
        first = int(match.group(3))
        current = first
        episodes.add((season, first))
        for marker, value in re.findall(r"([-–]?E?)(\d{1,3})", match.group(4), flags=re.I):
            episode = int(value)
            if marker.startswith(("-", "–")) and current < episode:
                episodes.update((season, number) for number in range(current + 1, episode + 1))
            else:
                episodes.add((season, episode))
            current = episode
    return episodes


def _media_episode_from_rel(rel: str, fallback_season: int = 1) -> tuple[Optional[int], Optional[int]]:
    """Recognize explicit numbering and common anime filename conventions."""
    name = _tv_filename(rel)
    explicit = _numbered_episodes(rel)
    if explicit:
        return min(explicit)
    season = _season_from_rel(rel)
    if season is None:
        season = fallback_season
    match = re.search(r"\b(?:Episode|Ep|E)[\s._-]*0*(\d{1,3})(?:v\d+)?\b", name, re.I)
    if not match:
        stem = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", Path(name).stem)
        match = re.search(r"^\s*0*(\d{1,3})(?:v\d+)?\s+[-–—]", stem, re.I)
        match = match or re.search(r"(?:^|\s)[-–—]\s*0*(\d{1,3})(?:v\d+)?(?:\s|$)", stem, re.I)
        match = match or re.search(r"(?:^|[\s._-])0*(\d{1,3})(?:v\d+)?\s*$", stem, re.I)
    value = int(match.group(1)) if match else 0
    return (season, value) if 0 < value < 400 else (None, None)


def _canonical_tv_filename(
    rel: str,
    fallback_season: int,
    fallback_episode: Optional[int] = None,
    show_name: str = "",
) -> Optional[str]:
    ext = Path(rel).suffix.lower()
    if ext not in _ALLOWED_VIDEO_EXT and ext not in _ALLOWED_SUB_EXT:
        return None
    season, episode = _media_episode_from_rel(rel, fallback_season)
    if episode is None:
        episode = fallback_episode
    if episode is None:
        return None
    season = fallback_season if season is None else season
    episode_code = _episode_label((season, episode))
    explicit = _numbered_episodes(rel)
    if len(explicit) > 1 and _is_episode_span(explicit):
        episode_code += f"-E{max(explicit)[1]:02d}"
    clean_show = _safe_title(show_name, max_len=120) if show_name else ""
    return f"{clean_show} {episode_code}{ext}" if clean_show else f"{episode_code}{ext}"


def _canonical_movie_filename(rel: str, movie_name: str) -> Optional[str]:
    ext = Path(rel).suffix.lower()
    if ext not in _ALLOWED_VIDEO_EXT and ext not in _ALLOWED_SUB_EXT:
        return None
    safe = _safe_title(movie_name, max_len=160)
    return f"{safe}{ext}"


def _detect_seasons(files: list[dict]) -> list[int]:
    """Distinct season numbers present across the staged video files."""
    seasons: set[int] = set()
    for f in files:
        rel = f.get("rel") or ""
        if Path(rel).suffix.lower() not in _ALLOWED_VIDEO_EXT:
            continue
        s = _season_from_rel(rel)
        if s is not None:
            seasons.add(s)
    return sorted(seasons)


def _guess_tv_show_season(title: str):
    t = (title or "").strip()
    # Try SxxExx, Season x, then bare Sxx (season pack)
    for pat in [
        r"(.*?)[\s.\-_\[]+S(\d{1,2})E\d{1,3}(?:v\d+)?\b",
        r"(.*?)[\s.\-_\[]+(\d{1,2})x\d{1,3}(?:v\d+)?\b",
        r"(.*?)[\s.\-_\[]+(?:Complete[\s.\-_]+)?Seasons?[\s.\-_]*(\d{1,2})\b",
        r"(.*?)[\s.\-_\[]+S(\d{1,2})\b",
    ]:
        m = re.search(pat, t, re.I)
        if m:
            show = re.sub(r"[._\-]", " ", m.group(1)).strip()
            # Strip any remaining bracket content from show name
            show = re.sub(r'\[[^\]]*\]|\([^)]*\)', '', show).strip()
            return show, int(m.group(2))
    return None, None


def _collect_files(staging_dir: Path) -> list[dict]:
    out = []
    paths = [p for p in sorted(staging_dir.rglob("*")) if p.is_file()]
    real_payload_ext = _ALLOWED_VIDEO_EXT | _ALLOWED_AUDIO_EXT | (_ALLOWED_BOOK_EXT - _TEXT_SIDE_EXT)
    text_is_junk = any(p.suffix.lower() in real_payload_ext for p in paths)
    for p in paths:
        try:
            rel = str(p.relative_to(staging_dir))
        except Exception:
            continue
        ext = p.suffix.lower()
        try:
            size = p.stat().st_size
        except Exception:
            size = 0
        if ext in _TEXT_SIDE_EXT and text_is_junk:
            action = "delete"
        elif ext in _ALLOWED_VIDEO_EXT or ext in _ALLOWED_AUDIO_EXT or ext in _ALLOWED_SUB_EXT or ext in _ALLOWED_BOOK_EXT:
            action = "keep"
        elif ext in _ALLOWED_BOOK_SIDECAR_EXT and re.search(r"(^|[._\-\s])(cover|folder|front|metadata)([._\-\s]|$)", p.name, re.I):
            action = "keep"
        elif ext in _JUNK_EXT or any(h in p.name.lower() for h in _JUNK_HINTS):
            action = "delete"
        else:
            action = "delete"
        out.append({"rel": rel, "size": size, "ext": ext, "default_action": action})
    out.sort(key=lambda x: (x["default_action"] != "keep", -x.get("size", 0), x["rel"]))
    return out


_AUDIOBOOK_FILE_EXT = {".m4b", ".aax"}
_AUDIOBOOK_TITLE_HINTS = re.compile(
    r'\b(unabridged|audiobook|audio\s+book|narrated\s+by|read\s+by)\b', re.IGNORECASE
)
_BOOK_FORMAT_HINTS = re.compile(
    r'\b(?:epub|pdf|mobi|azw3?|ebook|retail|true\s*pdf|converted|ocr|calibre|english|eng)\b',
    re.IGNORECASE,
)
_PRIMARY_BOOK_EXT = {".epub", ".pdf", ".mobi", ".azw", ".azw3", ".djvu", ".fb2", ".cbz", ".cbr"}


def _clean_audiobook_query(title: str) -> str:
    value = re.sub(r'\[[^\]]*\]|\([^)]*\)', ' ', str(title or ''))
    value = value.replace('.', ' ').replace('_', ' ')
    value = re.sub(
        r'\b(?:unabridged|audiobook|audio\s+book|m4b|aax|mp3|flac|aac|opus|'
        r'\d{2,3}\s*kbps|retail|chaptered|chapters?)\b',
        ' ',
        value,
        flags=re.IGNORECASE,
    )
    value = re.sub(r'\b(?:19|20)\d{2}\b', ' ', value)
    return ' '.join(value.split()).strip(' -')


def _clean_book_release_hints(title: str) -> tuple[str, str, str]:
    """Return a catalog query plus best-effort title and author hints."""
    value = str(title or '').replace('_', ' ').strip()
    value = re.sub(r'\.(?:epub|pdf|mobi|azw3?|djvu|fb2|cb[rz])$', '', value, flags=re.IGNORECASE)
    value = _BOOK_FORMAT_HINTS.sub(' ', value)
    value = re.sub(r'\[[^\]]*(?:book|series|volume|vol\.?)[^\]]*\]', ' ', value, flags=re.IGNORECASE)
    value = ' '.join(value.split()).strip(' -–—')
    if not value:
        return '', '', ''

    title_hint = value
    author_hint = ''
    patterns = (
        r'^(?P<title>.+?)\s+by\s+(?P<author>[^|]{3,100})$',
        r'^(?P<title>.+?)\s*\((?P<author>[^()\d]{3,100})\)\s*$',
        r'^(?P<title>.+?)\s+[-–—]\s+(?P<author>[^\[\]|\d]{3,100})$',
    )
    for pattern in patterns:
        match = re.match(pattern, value, flags=re.IGNORECASE)
        if not match:
            continue
        candidate_title = ' '.join(match.group('title').split()).strip(' -–—')
        candidate_author = ' '.join(match.group('author').split()).strip(' -–—')
        if candidate_title and 1 < len(candidate_author.split()) <= 8:
            title_hint, author_hint = candidate_title, candidate_author
            break
    query = ' '.join(part for part in (title_hint, author_hint) if part).strip() or value
    return query, title_hint, author_hint


def _book_match_score(release_query: str, candidate: dict) -> float:
    normalise = lambda value: re.sub(r'[^a-z0-9]+', ' ', str(value or '').casefold()).strip()
    release_text = normalise(release_query)
    release_tokens = set(release_text.split())
    title_text = normalise(candidate.get('title'))
    title_tokens = set(title_text.split())
    author_text = normalise(candidate.get('author'))
    author_tokens = set(author_text.split())
    if not release_tokens or not title_tokens:
        return 0.0
    score = 3.0 * (len(release_tokens & title_tokens) / len(title_tokens))
    if title_text and title_text in release_text:
        score += 1.5
    if author_tokens:
        score += 2.0 * (len(release_tokens & author_tokens) / len(author_tokens))
        if author_text in release_text:
            score += 1.0
    if candidate.get('coverUrl') or candidate.get('posterUrl'):
        score += 0.1
    return score


async def _ebook_metadata(title: str, limit: int = 8) -> tuple[list[dict], float, dict]:
    query, title_hint, author_hint = _clean_book_release_hints(title)
    hints = {'title': title_hint, 'author': author_hint, 'query': query}
    if len(query) < 2:
        return [], 0.0, hints
    try:
        payload = await book_recommendations.seed_search('books', query, limit=limit)
    except Exception as exc:
        logger.debug('Ebook metadata lookup failed query=%r: %s', query, exc)
        return [], 0.0, hints
    rows: list[tuple[float, dict]] = []
    for item in payload.get('items') or []:
        if not isinstance(item, dict) or not item.get('title'):
            continue
        candidate = {
            'source': item.get('source') or 'openlibrary',
            'kind': 'books',
            'type': 'book',
            'id': item.get('id'),
            'title': item.get('title'),
            'name': item.get('title'),
            'author': item.get('author') or '',
            'year': item.get('year'),
            'isbn': item.get('isbn') or '',
            'coverUrl': item.get('coverUrl') or item.get('posterUrl') or '',
            'posterUrl': item.get('posterUrl') or item.get('coverUrl') or '',
            'overview': item.get('overview') or '',
            'label': ' · '.join(str(value) for value in (item.get('title'), item.get('author'), item.get('year')) if value),
        }
        rows.append((_book_match_score(query, candidate), candidate))
    rows.sort(key=lambda row: row[0], reverse=True)
    if rows:
        best = rows[0][1]
        try:
            google_cover = await book_recommendations.find_cover(
                str(best.get('title') or title_hint),
                str(best.get('author') or author_hint),
                str(best.get('isbn') or ''),
            )
        except Exception as exc:
            logger.debug('Google Books cover lookup failed title=%r: %s', best.get('title'), exc)
            google_cover = ''
        if google_cover:
            best['coverUrl'] = google_cover
            best['posterUrl'] = google_cover
    return [row[1] for row in rows], (rows[0][0] if rows else 0.0), hints


def _audiobook_match_score(query: str, candidate: dict) -> float:
    normalise = lambda value: re.sub(r'[^a-z0-9]+', ' ', str(value or '').casefold()).strip()
    query_text = normalise(query)
    query_tokens = set(query_text.split())
    title_text = normalise(candidate.get('title'))
    title_tokens = set(title_text.split())
    author_text = normalise(candidate.get('author'))
    author_tokens = set(author_text.split())
    if not query_tokens or not title_tokens:
        return 0.0
    title_overlap = len(query_tokens & title_tokens) / len(title_tokens)
    author_overlap = len(query_tokens & author_tokens) / len(author_tokens) if author_tokens else 0.0
    score = title_overlap * 2.0 + author_overlap
    if title_text and title_text in query_text:
        score += 1.0
    return score


async def _audiobook_metadata(title: str, limit: int = 6) -> tuple[list[dict], float]:
    query = _clean_audiobook_query(title)
    if len(query) < 2:
        return [], 0.0
    try:
        payload = await book_recommendations.seed_search('audiobooks', query, limit=limit)
    except Exception as exc:
        logger.debug('Audiobook metadata lookup failed query=%r: %s', query, exc)
        return [], 0.0
    rows: list[tuple[float, dict]] = []
    for item in payload.get('items') or []:
        if not isinstance(item, dict) or not item.get('title'):
            continue
        candidate = {
            'source': 'openlibrary',
            'kind': 'audiobooks',
            'type': 'audiobook',
            'id': item.get('id'),
            'title': item.get('title'),
            'name': item.get('title'),
            'author': item.get('author') or '',
            'year': item.get('year'),
            'isbn': item.get('isbn') or '',
            'coverUrl': item.get('coverUrl') or item.get('posterUrl') or '',
            'posterUrl': item.get('posterUrl') or item.get('coverUrl') or '',
            'label': ' · '.join(str(value) for value in (item.get('title'), item.get('author'), item.get('year')) if value),
        }
        rows.append((_audiobook_match_score(query, candidate), candidate))
    rows.sort(key=lambda row: row[0], reverse=True)
    if rows:
        best = rows[0][1]
        try:
            cover = await book_recommendations.find_cover(
                str(best.get('title') or query),
                str(best.get('author') or ''),
                str(best.get('isbn') or ''),
            )
        except Exception as exc:
            logger.debug('Audiobook cover lookup failed title=%r: %s', best.get('title'), exc)
            cover = ''
        if cover:
            best['coverUrl'] = cover
            best['posterUrl'] = cover
    return [row[1] for row in rows], (rows[0][0] if rows else 0.0)


def _guess_category(title: str, files: list[dict]) -> str:
    video = [f for f in files if f["ext"] in _ALLOWED_VIDEO_EXT]
    audio = [f for f in files if f["ext"] in _ALLOWED_AUDIO_EXT]
    books = [f for f in files if f["ext"] in _ALLOWED_BOOK_EXT]
    if books and not video and not audio:
        return "books"
    # Audiobook: .m4b/.aax files, or audio-only with title hints
    ab_files = [f for f in audio if f["ext"] in _AUDIOBOOK_FILE_EXT]
    if ab_files and not video:
        return "audiobooks"
    if audio and not video and _AUDIOBOOK_TITLE_HINTS.search(title):
        return "audiobooks"
    tv_hits = sum(1 for f in video if re.search(r"[Ss]\d{1,2}[Ee]\d{1,2}", f["rel"]))
    if tv_hits >= 2:
        return "tv"
    if video and any(_season_from_rel(f.get("rel") or "") is not None for f in video):
        return "tv"
    if re.search(r"[Ss]\d{1,2}([Ee]\d{1,2})?\b|Season\s*\d+", title, re.I):
        return "tv"
    if audio and not video:
        return "music"
    if video:
        return "movies"
    return "other"


def _move_file(src: Path, dst: Path) -> None:
    """Move one file into the library, copying when staging and the library are different disks."""
    try:
        os.replace(src, dst)
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
        # A rename cannot cross filesystems (for example separate Docker bind mounts): copy, then remove.
        with tempfile.NamedTemporaryFile(dir=dst.parent, prefix=".atrium-import-", suffix=".part", delete=False) as file:
            pending = Path(file.name)
        try:
            shutil.copy2(src, pending)
            os.replace(pending, dst)
            src.unlink()
        finally:
            pending.unlink(missing_ok=True)


def _normalise_dest_type(value: str) -> str:
    value = (value or "").strip().lower()
    aliases = {
        "movie": "movies",
        "movies": "movies",
        "tv": "tv",
        "show": "tv",
        "series": "tv",
        "anime": "tv",
        "music": "music",
        "audiobook": "audiobooks",
        "audiobooks": "audiobooks",
        "book": "books",
        "books": "books",
        "youtube": "youtube",
        "other": "other",
    }
    return aliases.get(value, value)


def _resolve_under(base: Path, rel: str) -> Path:
    clean = (rel or "").lstrip("/").replace("\\", "/")
    p = (base / clean).resolve()
    b = base.resolve()
    if str(p) != str(b) and not str(p).startswith(str(b) + "/"):
        raise HTTPException(status_code=400, detail=f"Invalid path: {rel!r}")
    return p


def _allocate_unique_path(dest: Path) -> Path:
    if not dest.exists():
        return dest
    stem, suffix = dest.stem, dest.suffix
    for i in range(2, 1000):
        candidate = dest.with_name(f"{stem} ({i}){suffix}")
        if not candidate.exists():
            return candidate
    raise HTTPException(status_code=409, detail=f"Destination already exists: {dest.name}")


async def _save_audiobook_cover(url: str, dest_dir: Path) -> str:
    """Save verified catalog artwork as the Audiobookshelf sidecar cover."""
    from urllib.parse import urlparse
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return ""
    allowed = (
        "google.com", "googleusercontent.com", "openlibrary.org",
        "archive.org", "audiobookbay.lu",
    )
    host = parsed.hostname.casefold()
    if not any(host == domain or host.endswith(f".{domain}") for domain in allowed):
        return ""
    target = dest_dir / "cover.jpg"
    if target.exists():
        return str(target)
    tmp = dest_dir / ".cover.jpg.part"
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        async with httpx.AsyncClient(
            trust_env=False,
            follow_redirects=True,
            timeout=httpx.Timeout(connect=6.0, read=12.0, write=8.0, pool=5.0),
        ) as client:
            response = await client.get(str(url), headers={"Accept": "image/*"})
        response.raise_for_status()
        content_type = str(response.headers.get("content-type") or "").casefold()
        data = response.content
        if not content_type.startswith("image/") or len(data) < 256 or len(data) > 12 * 1024 * 1024:
            return ""
        tmp.write_bytes(data)
        tmp.replace(target)
        return str(target)
    except Exception as exc:
        logger.info("Audiobook cover sidecar unavailable host=%s error=%s", host, type(exc).__name__)
        return ""
    finally:
        tmp.unlink(missing_ok=True)


@router.get("/sources")
async def list_sources(_: None = Depends(require_auth)):
    """List available torrent sources and their supported categories."""
    return JSONResponse({
        name: {"categories": list(src.categories.keys())}
        for name, src in all_sources().items()
    })


async def _perform_search(q: str, source: str, category: str, page: int, deep: bool = False) -> dict:
    """Run a torrent search and return a JSON-able result dict.

    source=all defaults to the responsive providers used by automatic search.
    deep=True also consults scraper-backed providers for exact/manual searches.
    Raises HTTPException for an explicitly-selected source that fails/times out."""
    sources = all_sources()

    async def _search_with_timeout(name: str, src, timeout: float, strict: bool = False):
        try:
            return await asyncio.wait_for(src.search(q, category, page), timeout=timeout)
        except asyncio.TimeoutError:
            logger.warning("Source %s timed out after %.0fs", name, timeout)
            if strict:
                raise HTTPException(status_code=504, detail=f"{name} search timed out")
            return []
        except HTTPException:
            raise
        except Exception as e:
            logger.warning("Source %s search error: %s", name, e)
            if strict:
                raise HTTPException(status_code=502, detail=f"{name} search failed")
            return []

    if source == "all":
        source_map = _DEEP_ALL_SOURCES_BY_CATEGORY if deep else _FAST_ALL_SOURCES_BY_CATEGORY
        selected_names = source_map.get(category, source_map["all"])
        task_map = {
            name: _search_with_timeout(name, sources[name], timeout=_ALL_SOURCE_TIMEOUTS.get(name, 8.0))
            for name in selected_names
            if name in sources
        }
    else:
        src = get_source(source)
        if not src:
            raise HTTPException(status_code=400, detail=f"Unknown source: {source!r}")
        task_map = {source: _search_with_timeout(source, src, timeout=_SOURCE_TIMEOUTS.get(source, 20.0), strict=True)}

    results_by_source = await asyncio.gather(*task_map.values())
    combined = []
    for name, result in zip(task_map.keys(), results_by_source):
        combined.extend(r.to_dict() for r in result)

    combined.sort(key=lambda x: x.get("seeders", 0), reverse=True)
    return {
        "results": combined,
        "total": len(combined),
        "sources": list(task_map.keys()),
        "mode": ("deep" if deep else "fast") if source == "all" else "source",
        "query": q,
        "page": page,
    }


@router.get("/search")
async def search(
    q: str = Query(..., min_length=1, max_length=200),
    source: str = Query("all"),
    category: str = Query("all"),
    page: int = Query(1, ge=1, le=50),
    deep: bool = Query(False),
    _: None = Depends(require_auth),
):
    """Synchronous search (used by desktop / fast sources)."""
    return JSONResponse(await _perform_search(q, source, category, page, deep=deep))


# ── Async search jobs ────────────────────────────────────────────────────────
# Slow scraper sources (AudioBookBay) can take 30–90s. Holding one fetch open
# that long is unreliable on iOS Safari / installed PWAs, which abort long
# requests when the page is backgrounded or the system reclaims the socket.
# A job is submitted in a quick request; the client then polls fast endpoints
# that iOS never kills. Jobs are kept in memory and mirrored to small JSON
# snapshots so polling still works if Uvicorn has multiple worker processes.
_SEARCH_JOBS: dict[str, dict] = {}
_SEARCH_JOBS_LOCK = asyncio.Lock()
_SEARCH_JOB_CREATES: dict[str, list[float]] = {}
_JOB_TTL = 180
_JOB_MAX_PER_USER = 3
_JOB_CREATE_WINDOW = 300
_JOB_CREATE_MAX = 10


def _corr(value: str = "") -> str:
    raw = (value or "").strip()
    if re.match(r"^[A-Za-z0-9._:\-]{8,80}$", raw):
        return raw[:80]
    return secrets.token_urlsafe(10)


def _job_dir() -> Path:
    return get_settings().search_jobs_dir


def _job_file(job_id: str) -> Path:
    return _job_dir() / f"{job_id}.json"


def _job_public(job: dict) -> dict:
    return {
        k: v for k, v in job.items()
        if k in {"status", "owner", "created", "elapsed", "result", "error", "http_status", "correlation_id", "poll_count", "last_polled", "source", "category"}
    }


def _write_job(job_id: str, job: dict) -> None:
    try:
        d = _job_dir()
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / f".{job_id}.{os.getpid()}.tmp"
        tmp.write_text(json.dumps(_job_public(job)), encoding="utf-8")
        tmp.replace(_job_file(job_id))
    except Exception as e:
        logger.debug("search job snapshot write skipped job=%s error=%s", job_id, type(e).__name__)


def _load_job(job_id: str) -> dict | None:
    mem = _SEARCH_JOBS.get(job_id)
    if mem:
        return mem
    try:
        p = _job_file(job_id)
        if not p.is_file():
            return None
        job = json.loads(p.read_text(encoding="utf-8"))
        if time.time() - float(job.get("created") or 0) > _JOB_TTL:
            p.unlink(missing_ok=True)
            return None
        _SEARCH_JOBS[job_id] = job
        return job
    except Exception as e:
        logger.debug("search job snapshot read skipped job=%s error=%s", job_id, type(e).__name__)
        return None


def _prune_jobs() -> None:
    now = time.time()
    for jid in [j for j, v in _SEARCH_JOBS.items() if now - v["created"] > _JOB_TTL]:
        _SEARCH_JOBS.pop(jid, None)
        try:
            _job_file(jid).unlink(missing_ok=True)
        except Exception:
            pass
    try:
        d = _job_dir()
        if d.is_dir():
            for p in d.glob("*.json"):
                try:
                    data = json.loads(p.read_text(encoding="utf-8"))
                    if now - float(data.get("created") or 0) > _JOB_TTL:
                        p.unlink(missing_ok=True)
                except Exception:
                    p.unlink(missing_ok=True)
    except Exception:
        pass
    for owner in list(_SEARCH_JOB_CREATES):
        hits = [t for t in _SEARCH_JOB_CREATES.get(owner, []) if now - t < _JOB_CREATE_WINDOW]
        if hits:
            _SEARCH_JOB_CREATES[owner] = hits
        else:
            _SEARCH_JOB_CREATES.pop(owner, None)


async def _run_search_job(job_id: str, q: str, source: str, category: str, page: int) -> None:
    started = time.time()
    job = _SEARCH_JOBS.get(job_id) or _load_job(job_id) or {}
    corr = job.get("correlation_id") or ""
    owner = job.get("owner") or ""
    logger.info("torrent search job start corr=%s job=%s user=%s source=%s category=%s", corr, job_id, owner, source, category)
    try:
        data = await _perform_search(q, source, category, page)
        job = _SEARCH_JOBS.get(job_id) or _load_job(job_id)
        if job:
            job.update(status="done", result=data, elapsed=round(time.time() - started, 2))
            _write_job(job_id, job)
            logger.info("torrent search job done corr=%s job=%s user=%s elapsed_ms=%d results=%d",
                        corr, job_id, owner, int((time.time() - started) * 1000), len(data.get("results") or []))
    except HTTPException as e:
        job = _SEARCH_JOBS.get(job_id) or _load_job(job_id)
        if job:
            job.update(status="error", error=str(e.detail), http_status=e.status_code,
                       elapsed=round(time.time() - started, 2))
            _write_job(job_id, job)
        logger.warning("torrent search job error corr=%s job=%s user=%s status=%s elapsed_ms=%d",
                       corr, job_id, owner, e.status_code, int((time.time() - started) * 1000))
    except Exception as e:
        logger.warning("torrent search job failed corr=%s job=%s user=%s error=%s", corr, job_id, owner, type(e).__name__)
        job = _SEARCH_JOBS.get(job_id) or _load_job(job_id)
        if job:
            job.update(status="error", error="Search failed", http_status=500,
                       elapsed=round(time.time() - started, 2))
            _write_job(job_id, job)


@router.post("/search-jobs")
async def create_search_job(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    q = (body.get("q") or "").strip()
    if not q or len(q) > 200:
        raise HTTPException(status_code=400, detail="Query required")
    source = (body.get("source") or "all").strip()[:40]
    category = (body.get("category") or "all").strip()[:40]
    correlation_id = _corr(body.get("correlation_id") or req.headers.get("x-request-id") or "")
    try:
        page = int(body.get("page") or 1)
    except Exception:
        page = 1
    page = min(max(page, 1), 50)

    job_id = secrets.token_urlsafe(12)
    owner = claims.get("jellyfin_id") or claims.get("sub") or ""
    async with _SEARCH_JOBS_LOCK:
        _prune_jobs()
        active = [
            j for j in _SEARCH_JOBS.values()
            if j.get("owner") == owner and j.get("status") == "pending"
        ]
        if len(active) >= _JOB_MAX_PER_USER:
            raise HTTPException(status_code=429, detail="Too many active searches. Wait for one to finish.")
        now = time.time()
        hits = [t for t in _SEARCH_JOB_CREATES.get(owner, []) if now - t < _JOB_CREATE_WINDOW]
        if len(hits) >= _JOB_CREATE_MAX:
            raise HTTPException(status_code=429, detail="Too many searches. Try again in a few minutes.")
        hits.append(now)
        _SEARCH_JOB_CREATES[owner] = hits
        _SEARCH_JOBS[job_id] = {
            "status": "pending",
            "owner": owner,
            "created": time.time(),
            "correlation_id": correlation_id,
            "poll_count": 0,
            "source": source,
            "category": category,
        }
        _write_job(job_id, _SEARCH_JOBS[job_id])
    logger.info("torrent search job create corr=%s job=%s user=%s source=%s category=%s", correlation_id, job_id, owner, source, category)
    asyncio.create_task(_run_search_job(job_id, q, source, category, page))
    return JSONResponse({"job_id": job_id, "status": "pending", "correlation_id": correlation_id})


@router.get("/search-jobs/{job_id}")
async def get_search_job(job_id: str, claims: dict = Depends(require_auth)):
    async with _SEARCH_JOBS_LOCK:
        _prune_jobs()
        job = _load_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Search job not found or expired")
        owner = claims.get("jellyfin_id") or claims.get("sub") or ""
        if job.get("owner") and job["owner"] != owner:
            raise HTTPException(status_code=403, detail="Not your search job")
        job["poll_count"] = int(job.get("poll_count") or 0) + 1
        job["last_polled"] = time.time()
        _write_job(job_id, job)
        payload = {
            "status": job["status"],
            "elapsed": job.get("elapsed", 0),
            "expires_in": max(0, int(_JOB_TTL - (time.time() - job["created"]))),
            "correlation_id": job.get("correlation_id") or "",
            "poll_count": job.get("poll_count") or 0,
        }
        if job["status"] == "done":
            payload.update(job["result"])
        elif job["status"] == "error":
            payload["error"] = job.get("error", "Search failed")
            payload["http_status"] = job.get("http_status", 500)
    logger.info("torrent search job poll corr=%s job=%s user=%s state=%s poll=%s",
                job.get("correlation_id") or "", job_id, owner, payload["status"], payload["poll_count"])
    return JSONResponse(payload)


@router.get("/trending")
async def trending(
    source: str = Query("piratebay"),
    category: str = Query("all"),
    _: None = Depends(require_auth),
):
    src = get_source(source)
    if not src:
        raise HTTPException(status_code=400, detail=f"Unknown source: {source!r}")
    try:
        results = await src.trending(category)
    except NotImplementedError:
        raise HTTPException(status_code=400, detail=f"Source {source!r} does not support trending")
    return JSONResponse({"results": [r.to_dict() for r in results]})


@router.get("/top")
async def top(
    source: str = Query("piratebay"),
    category: str = Query("all"),
    _: None = Depends(require_auth),
):
    src = get_source(source)
    if not src:
        raise HTTPException(status_code=400, detail=f"Unknown source: {source!r}")
    try:
        results = await src.top(category)
    except NotImplementedError:
        raise HTTPException(status_code=400, detail=f"Source {source!r} does not support top")
    return JSONResponse({"results": [r.to_dict() for r in results]})


@router.get("/recommendations")
async def recommendations(
    refresh: bool = Query(False),
    claims: dict = Depends(require_auth),
):
    """Recommend movies/TV that are not already in Jellyfin.

    This endpoint never searches torrent providers. It only prepares safe
    search suggestions; the user must explicitly search and choose a torrent.
    """
    return JSONResponse(await _torrent_recommendations_payload(
        refresh=refresh,
        owner=user_lists.owner_key(claims),
        jellyfin_id=str(claims.get("jellyfin_id") or ""),
        requester=str(claims.get("sub") or claims.get("username") or ""),
    ))


_BROWSE_CACHE: dict[str, tuple[float, dict]] = {}
_BROWSE_TTL_SECONDS = 20 * 60


async def _browse_public_items(rows: list[dict], kind: str) -> list[dict]:
    """TMDB rows -> browse cards. Unlike recommendation rails, titles already
    in Jellyfin stay in the grid (marked ``owned``) so pages keep 20 cards."""
    candidates: list[dict] = []
    seen: set[str] = set()
    for item in rows:
        item_kind = "anime" if kind == "anime" else _recommendation_media_type(item)
        if item_kind not in {"movie", "tv", "anime"}:
            continue
        name = _recommendation_title(item)
        if not name:
            continue
        year = _recommendation_year(item)
        key = f"{item_kind}:{item.get('id')}"
        if key in seen:
            continue
        seen.add(key)
        candidates.append({**item, "_kind": item_kind, "_name": name, "_year": year})
    availability = await jellyfin.check_titles([
        f"{item['_name']} {item['_year']}".strip() if item["_year"] else item["_name"]
        for item in candidates
    ] + [item["_name"] for item in candidates])
    public: list[dict] = []
    for item in candidates:
        name, year, item_kind = item["_name"], item["_year"], item["_kind"]
        owned = bool(availability.get(f"{name} {year}".strip() if year else name) or availability.get(name))
        public.append({
            "id": f"{item_kind}-{item.get('id')}",
            "tmdbId": item.get("id"),
            "type": item_kind,
            "title": name,
            "year": year,
            "overview": (item.get("overview") or "").strip()[:320],
            "posterUrl": tmdb.poster_url(item.get("poster_path") or ""),
            "backdropUrl": tmdb.backdrop_url(item.get("backdrop_path") or ""),
            "rating": round(float(item.get("vote_average") or 0), 1) if item.get("vote_average") is not None else 0,
            "genreIds": [int(g) for g in (item.get("genre_ids") or []) if str(g).isdigit()],
            "libraryStatus": "owned" if owned else "missing",
            "category": "movies" if item_kind == "movie" else ("anime" if item_kind == "anime" else "tv"),
            "searchQuery": _recommendation_search_query(item),
        })
    return public


@router.get("/browse")
async def browse_catalogue(
    kind: str = Query("movie", pattern="^(movie|tv|anime|all)$"),
    sort: str = Query("popular", pattern="^(popular|trending|top|new)$"),
    genre: int = Query(0, ge=0, le=100000),
    page: int = Query(1, ge=1, le=500),
    _: None = Depends(require_auth),
):
    """A paged catalogue behind every "See all" button on Watch → Find new.

    TMDB discover (or trending) for one kind, optionally narrowed to a genre.
    Titles already in Jellyfin are kept and marked so the grid stays full.
    """
    key = f"{kind}:{sort}:{genre}:{page}"
    now = time.time()
    hit = _BROWSE_CACHE.get(key)
    if hit and now - hit[0] < _BROWSE_TTL_SECONDS:
        return JSONResponse(hit[1])
    if now - getattr(jellyfin, "_LIBRARY_LAST_FETCH", 0.0) > getattr(jellyfin, "_LIBRARY_TTL", 3600.0):
        await jellyfin.refresh_library_cache()
    genre_kind = "movie" if kind == "movie" else "tv"
    (rows, total_pages, status), (genre_rows, _genre_status) = await asyncio.gather(
        tmdb.browse(kind, sort, genre, page),
        tmdb.genres(genre_kind) if kind != "all" else _no_genres(),
    )
    if kind == "anime":
        genre_rows = [g for g in genre_rows if g["id"] != tmdb.ANIMATION_GENRE]
    items = await _browse_public_items(rows, kind)
    payload = {
        "kind": kind,
        "sort": sort,
        "genre": genre,
        "page": page,
        "totalPages": min(total_pages, 500),
        "items": items,
        "genres": genre_rows,
        "status": status,
    }
    if status == "ok":
        if len(_BROWSE_CACHE) > 400:
            _BROWSE_CACHE.clear()
        _BROWSE_CACHE[key] = (now, payload)
    return JSONResponse(payload)


async def _no_genres() -> tuple[list[dict], str]:
    return [], "ok"


@router.get("/recommendations/seeds")
async def recommendation_seeds(
    q: str = Query("", max_length=120),
    limit: int = Query(8, ge=1, le=36),
    _: None = Depends(require_auth),
):
    direct_result, tv_result, movie_result, people_result = await asyncio.gather(
        tmdb.search_multi(q, limit=limit),
        tmdb.search_tv(q),
        tmdb.search_movie(q),
        tmdb.search_person_credits(q, limit=limit),
    )
    direct_items, direct_status = direct_result
    tv_items, tv_status = tv_result
    movie_items, movie_status = movie_result
    person_items, person_status = people_result
    tv_items = [
        {
            **item,
            "media_type": "tv",
            **({"category": "anime"} if item.get("original_language") == "ja" and 16 in (item.get("genre_ids") or []) else {}),
        }
        for item in tv_items
    ]
    movie_items = [{**item, "media_type": "movie"} for item in movie_items]

    def _seed_rank(item: dict) -> tuple[float, float]:
        normalise = lambda value: re.sub(r"[^a-z0-9]+", " ", str(value or "").casefold()).strip()
        wanted = re.sub(r"^the\s+", "", normalise(q))
        wanted_title = re.sub(r"\s+(?:19|20)\d{2}$", "", wanted).strip()
        matched_person = normalise(item.get("_matched_person"))
        if matched_person and matched_person == normalise(q):
            return 5.0, float(item.get("popularity") or 0)
        year = _recommendation_year(item)
        names = [
            re.sub(r"^the\s+", "", normalise(item.get(key)))
            for key in ("title", "name", "original_title", "original_name")
        ]
        exact = max((
            4 if name == wanted or (year and f"{name} {year}" == wanted)
            else 3 if wanted_title and name == wanted_title
            else 2 if name.startswith(wanted_title or wanted)
            else 1 if (wanted_title or wanted) and (wanted_title or wanted) in name
            else 0
        ) for name in names)
        return float(exact), float(item.get("popularity") or 0)

    seen: set[tuple[str, int]] = set()
    items = []
    candidates = [*direct_items, *tv_items, *movie_items, *person_items]
    candidates.sort(key=_seed_rank, reverse=True)
    for item in candidates:
        ident = (str(item.get("media_type") or ""), int(item.get("id") or 0))
        if ident in seen:
            continue
        seen.add(ident)
        items.append(item)
        if len(items) >= limit:
            break
    statuses = (direct_status, tv_status, movie_status, person_status)
    status = "ok" if items else next((value for value in statuses if value != "ok"), "ok")
    public_items = [_public_seed(item) for item in items]
    library_queries = []
    for item in public_items:
        library_queries.append(item["title"])
        if item.get("year"):
            library_queries.append(f"{item['title']} {item['year']}")
    availability = await jellyfin.check_titles(library_queries)
    for item in public_items:
        owned = bool(
            availability.get(item["title"])
            or (item.get("year") and availability.get(f"{item['title']} {item['year']}"))
        )
        item["libraryStatus"] = "owned" if owned else "missing"
    return JSONResponse({
        "items": public_items,
        "provider": {"id": "tmdb", "available": status == "ok", "message": status},
    })


@router.post("/recommendations/seed")
async def recommendations_from_seed(req: Request, _: None = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    seed = body.get("seed") if isinstance(body.get("seed"), dict) else body
    if not isinstance(seed, dict):
        raise HTTPException(status_code=400, detail="Choose a movie or TV show first")
    return JSONResponse(await _seed_recommendations(seed))


@router.get("/media-details/{media_type}/{tmdb_id}")
async def media_details(
    media_type: str,
    tmdb_id: int,
    _: None = Depends(require_auth),
):
    kind = "tv" if media_type in {"tv", "anime", "series"} else media_type
    data, status = await tmdb.details(kind, tmdb_id)
    seasons = data.get("seasons") or []
    last_episode = data.get("last_episode_to_air") or {}
    next_episode = data.get("next_episode_to_air") or {}
    last_season = int(last_episode.get("season_number") or 0)
    last_number = int(last_episode.get("episode_number") or 0)
    show_ended = str(data.get("status") or "").lower() == "ended"

    def _aired_episode_count(season: dict) -> int:
        number = int(season.get("season_number") or 0)
        total = int(season.get("episode_count") or 0)
        if show_ended or not last_season:
            return total
        if number < last_season:
            return total
        if number == last_season:
            return min(total or last_number, last_number)
        return 0

    season_rows = [
        {
            "number": season.get("season_number"),
            "name": season.get("name") or "",
            "episodeCount": season.get("episode_count") or 0,
            "airedEpisodeCount": _aired_episode_count(season),
            "airDate": season.get("air_date") or "",
        }
        for season in seasons
        if int(season.get("season_number") or 0) > 0
    ]
    reported_season_count = int(data.get("number_of_seasons") or 0)
    detected_season_count = max([int(row.get("number") or 0) for row in season_rows] or [0])
    library_episodes = {}
    series_title = str(data.get("name") or data.get("original_name") or "").strip()
    if kind == "tv" and series_title:
        try:
            library_episodes = await jellyfin.series_episode_numbers(series_title)
        except Exception:
            library_episodes = {}
    return JSONResponse({
        "provider": {"id": "tmdb", "available": status == "ok", "message": status},
        "type": media_type,
        "tmdbId": tmdb_id,
        "backdropUrl": tmdb.backdrop_url(data.get("backdrop_path") or ""),
        "posterUrl": tmdb.poster_url(data.get("poster_path") or "", "w780"),
        "seasonCount": max(reported_season_count, detected_season_count),
        "episodeCount": int(data.get("number_of_episodes") or 0),
        "status": data.get("status") or "",
        "inProduction": bool(data.get("in_production")),
        "lastEpisodeToAir": {
            "season": last_season,
            "episode": last_number,
            "airDate": last_episode.get("air_date") or "",
        },
        "nextEpisodeToAir": {
            "season": int(next_episode.get("season_number") or 0),
            "episode": int(next_episode.get("episode_number") or 0),
            "airDate": next_episode.get("air_date") or "",
        },
        "runtime": (data.get("runtime") or (data.get("episode_run_time") or [""])[0] or ""),
        "genres": [g.get("name") for g in data.get("genres") or [] if g.get("name")],
        "rating": round(float(data.get("vote_average") or 0), 1) if data.get("vote_average") is not None else 0,
        "seasons": season_rows,
        "libraryEpisodes": {str(season): episodes for season, episodes in library_episodes.items()},
    })


@router.get("/media-details/{media_type}/{tmdb_id}/season/{season_number}")
async def media_season_details(
    media_type: str,
    tmdb_id: int,
    season_number: int,
    _: None = Depends(require_auth),
):
    if media_type not in {"tv", "anime", "series"} or season_number < 1:
        raise HTTPException(status_code=400, detail="A TV/anime season is required")
    data, status = await tmdb.season_details(tmdb_id, season_number)
    episodes = [
        {
            "number": int(item.get("episode_number") or 0),
            "name": item.get("name") or f"Episode {item.get('episode_number') or ''}",
            "airDate": item.get("air_date") or "",
            "overview": item.get("overview") or "",
            "runtime": item.get("runtime") or 0,
        }
        for item in (data.get("episodes") or [])
        if int(item.get("episode_number") or 0) > 0
    ]
    return JSONResponse({
        "provider": {"id": "tmdb", "available": status == "ok", "message": status},
        "season": season_number,
        "name": data.get("name") or f"Season {season_number}",
        "episodes": episodes,
    })


# ── Download management ───────────────────────────────────────────────────────

@router.post("/download")
async def download(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    magnet = (body.get("magnet") or "").strip()
    title = (body.get("title") or "").strip()
    category = (body.get("category") or "other").strip()
    profile_id = (body.get("profile_id") or body.get("download_profile") or "").strip()
    profile = dl_queue.download_profile(profile_id, category)
    if profile_id:
        category = profile.get("category") or category
    kindle_send = bool(body.get("kindle_send", False))
    kindle_send_all = bool(body.get("kindle_send_all", False))
    is_book_category = category.lower() in {"book", "books", "ebook", "ebooks"}
    is_books_workflow_category = is_book_category or category.lower() in {"audiobook", "audiobooks"}
    workflow_owner = "books" if is_books_workflow_category else ""
    # Ebook requests may opt into the queue's safe auto-import path. That path
    # accepts only known book formats and harmless sidecars; mixed/unknown
    # payloads still stop in Transfers for a human decision.
    book_auto_import = bool(body.get("book_auto_import", False)) and is_book_category

    if not magnet or not magnet.startswith("magnet:"):
        raise HTTPException(status_code=400, detail="Valid magnet URI required")
    if not title:
        raise HTTPException(status_code=400, detail="title required")

    media_title = (body.get("media_title") or body.get("mediaTitle") or body.get("search_title") or "").strip()
    media_year = str(body.get("media_year") or body.get("year") or "").strip()
    media_type = str(body.get("media_type") or body.get("type") or "").strip().lower()
    requested_season = 0
    requested_episode = 0
    try:
        requested_season = int(body.get("season") or 0)
    except Exception:
        requested_season = 0
    try:
        requested_episode = int(body.get("episode") or 0)
    except Exception:
        requested_episode = 0
    allow_duplicate_episode = bool(body.get("allow_duplicate_episode"))
    requested_seasons: list[int] = []
    raw_seasons = body.get("seasons") or []
    for value in (raw_seasons[:20] if isinstance(raw_seasons, list) else []):
        try:
            season_number = int(value)
        except (TypeError, ValueError):
            continue
        if 0 < season_number < 100 and season_number not in requested_seasons:
            requested_seasons.append(season_number)
    duplicate_category = category.lower()
    if duplicate_category in {"movies", "movie", "tv", "anime"}:
        check_title = media_title or _clean_title(title) or title
        candidates = [check_title]
        if media_year:
            candidates.insert(0, f"{check_title} {media_year}".strip())
        try:
            matches = await jellyfin.check_titles(candidates)
        except Exception:
            matches = {}
        duplicate_found = any(matches.get(candidate) for candidate in candidates)
        is_tv_request = duplicate_category in {"tv", "anime"} or media_type in {"tv", "anime", "series"}
        if duplicate_found and is_tv_request:
            if requested_seasons:
                season_states = await asyncio.gather(*(
                    jellyfin.series_has_season(check_title, season_number)
                    for season_number in requested_seasons
                ))
                # A multi-season pack remains useful when even one included
                # season is absent. The review step still protects unrelated
                # movie/extras files before anything is moved into Jellyfin.
                duplicate_found = all(season_states)
            elif requested_season <= 0:
                guessed_title, requested_season = _guess_tv_show_season(title)
                if not media_title and guessed_title:
                    check_title = guessed_title
            if requested_episode <= 0:
                _, guessed_episode = _episode_from_rel(title)
                requested_episode = int(guessed_episode or 0)
            if not requested_seasons and requested_season > 0 and requested_episode > 0:
                duplicate_found = await jellyfin.series_has_episode(check_title, requested_season, requested_episode)
            elif not requested_seasons and requested_season > 0 and not await jellyfin.series_has_season(check_title, requested_season):
                duplicate_found = False
        exact_episode_override = (
            allow_duplicate_episode
            and is_tv_request
            and requested_season > 0
            and requested_episode > 0
            and not requested_seasons
        )
        if duplicate_found and not exact_episode_override:
            if requested_seasons:
                season_label = " seasons " + ", ".join(str(number) for number in requested_seasons)
            elif is_tv_request and requested_season > 0 and requested_episode > 0:
                season_label = f" S{requested_season:02d}E{requested_episode:02d}"
            else:
                season_label = f" season {requested_season}" if is_tv_request and requested_season > 0 else ""
            raise HTTPException(
                status_code=409,
                detail=f"{check_title}{season_label} is already in Jellyfin. Pick something that is not already in your library.",
            )

    # Extract info_hash from magnet
    import urllib.parse
    parsed = urllib.parse.parse_qs(urllib.parse.urlparse(magnet).query)
    xt = (parsed.get("xt") or [""])[0]
    info_hash = xt.split(":")[-1].lower() if xt else ""

    requested_by = claims.get("sub", "")

    # Per-user Kindle auto-send only attaches if the user actually has a
    # Kindle linked. Silently ignored otherwise so the request still queues.
    kindle_user_id = ""
    kindle_email = ""
    if kindle_send:
        jid = claims.get("jellyfin_id") or ""
        if jid:
            from app.auth import kindle_store as _ks
            linked = _ks.get_emails(jid)
            requested_raw = (body.get("kindle_email") or "").strip()
            requested = _ks.normalize_email(requested_raw)
            if linked and kindle_send_all:
                kindle_user_id = jid
                kindle_email = "__all__"
            elif linked and requested and requested in linked:
                kindle_user_id = jid
                kindle_email = requested
            elif linked and requested_raw:
                raise HTTPException(status_code=400, detail="Kindle address is not linked to your account")
            elif linked and not requested:
                kindle_user_id = jid

    # Per-user Kobo auto-send: validate that requested Kobo device ids belong
    # to the caller (paired Send2Ereader receivers). Silently dropped otherwise
    # so the download still queues. The receiver may be offline at queue time —
    # delivery is attempted when the download finishes.
    auto_user_id = kindle_user_id
    kobo_device_ids = ""
    kobo_req = body.get("kobo_device_ids") or []
    if kobo_req:
        jid = claims.get("jellyfin_id") or ""
        if jid:
            from app.auth import kobo_store as _ks
            owned = {d["id"] for d in _ks.list_devices(jid)}
            valid = [d for d in kobo_req if isinstance(d, str) and d in owned]
            if valid:
                auto_user_id = jid
                kobo_device_ids = ",".join(valid)

    fallback_candidates = []
    for row in (body.get("fallback_candidates") or [])[:4]:
        if not isinstance(row, dict):
            continue
        fallback_magnet = str(row.get("magnet") or "").strip()
        if not fallback_magnet.startswith("magnet:"):
            continue
        try:
            fallback_seeders = max(0, int(row.get("seeders") or 0))
        except (TypeError, ValueError):
            fallback_seeders = 0
        fallback_candidates.append({
            "magnet": fallback_magnet[:8000],
            "title": str(row.get("title") or "")[:300],
            "source": str(row.get("source") or "")[:80],
            "seeders": fallback_seeders,
        })

    entry = await dl_queue.add(
        title, magnet, info_hash, category, requested_by,
        kindle_user_id=auto_user_id,
        kindle_email=kindle_email,
        kindle_requested=bool(kindle_user_id),
        kobo_device_ids=kobo_device_ids,
        book_auto_import=book_auto_import,
        workflow_owner=workflow_owner,
        media_title=str(body.get("media_title") or "")[:300],
        media_author=str(body.get("media_author") or "")[:240],
        media_year=str(body.get("media_year") or "")[:16],
        media_cover_url=str(body.get("media_cover_url") or "")[:2000],
        requested_season=requested_season,
        requested_episode=requested_episode,
        fallback_candidates=fallback_candidates,
    )
    request_kind = "books" if category in {"book", "books", "ebook", "ebooks"} else ("audiobooks" if category == "audiobooks" else "torrents")
    try:
        activity_service.link_media_request_to_queue(
            requested_by,
            kind=request_kind,
            queue_kind="torrent",
            queue_item_id=entry["id"],
            title=entry.get("title") or title,
            source_url=magnet,
            item=entry,
        )
    except Exception:
        logger.debug("Request link skipped for torrent queue item %s", entry.get("id"), exc_info=True)
    return JSONResponse({
        "success": True,
        "id": entry["id"],
        "status": entry["status"],
        "reused": bool(entry.get("reused")),
        "download_profile": profile,
        "kindle_send_scheduled": bool(kindle_user_id),
        "kobo_send_scheduled": bool(kobo_device_ids),
    })


@router.get("/download-profiles")
async def download_profiles(_: None = Depends(require_auth)):
    return JSONResponse({"items": dl_queue.download_profiles()})


@router.get("/queue/health")
async def queue_health(_: None = Depends(require_auth)):
    snapshot = dl_queue.queue_health_snapshot()
    settings = get_settings()
    storage = {}
    try:
        probe = settings.staging_base_dir if settings.staging_base_dir.exists() else settings.staging_base_dir.parent
        usage = shutil.disk_usage(str(probe))
        storage = {
            "ok": usage.free / 1e9 >= settings.min_free_gb,
            "free_gb": round(usage.free / 1e9, 1),
            "used_pct": round((usage.used / usage.total) * 100, 1) if usage.total else 0,
            "path": str(probe),
        }
    except Exception as exc:
        storage = {"ok": False, "error": type(exc).__name__}
    return JSONResponse({**snapshot, "storage": storage})


@router.post("/queue/recover")
async def recover_queue(req: Request, _: None = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    result = await dl_queue.auto_recover(body if isinstance(body, dict) else {})
    activity_router.invalidate_alerts_cache()
    return JSONResponse(result)


@router.get("/queue/recovery-settings")
async def get_recovery_settings(_: None = Depends(require_auth)):
    return JSONResponse(dl_queue.recovery_settings())


@router.post("/queue/recovery-settings")
async def save_recovery_settings(req: Request, _: None = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    return JSONResponse(dl_queue.save_recovery_settings(body if isinstance(body, dict) else {}))


@router.get("/queue/events")
async def queue_events(limit: int = 120, _: None = Depends(require_auth)):
    return JSONResponse({"items": dl_queue.queue_events(limit)})


@router.get("/queue/archive")
async def queue_archive(_: None = Depends(require_auth)):
    return JSONResponse(dl_queue.archive_summary())


@router.post("/queue/archive")
async def archive_completed_queue(claims: dict = Depends(require_auth)):
    result = await dl_queue.archive_terminal_history()
    if result.get("archived"):
        activity_service.log_event(
            claims.get("sub") or claims.get("display_name") or "system",
            "torrent",
            "Queue history archived",
            f"{result.get('archived')} completed item(s)",
            "ok",
            {"archived": result.get("archived"), "skipped": result.get("skipped")},
        )
        activity_router.invalidate_alerts_cache()
    return JSONResponse(result)


@router.get("/queue")
async def get_queue(
    state: str = Query("all", pattern="^(all|active|ready|done|moved|completed|failed|history|archived)$"),
    _: None = Depends(require_auth),
):
    items = dl_queue.all_items(state)
    ready = dl_queue.all_items("ready")
    for row in [*items, *ready]:
        if row.get("queue_group") == "ready":
            qid = str(row.get("id") or "")
            pending = awaiting_auto_move(qid)
            row["auto_move_pending"] = pending
            row["review_reason"] = auto_move_review_reason(qid)
            if pending:
                row["auto_move_phase"] = (
                    "moving" if qid in _PROCESSING else "checking" if qid in _AUTO_MOVE_CHECKING else "waiting"
                )
    return JSONResponse({
        "queue": items,
        "total": len(items),
        "state": state,
        "active": dl_queue.all_items("active"),
        "ready": ready,
        "moved": dl_queue.all_items("moved"),
        "failed": dl_queue.all_items("failed"),
        "history": dl_queue.all_items("history"),
        "archived": dl_queue.all_items("archived"),
        "health": dl_queue.queue_health_snapshot(),
        "archive_summary": dl_queue.archive_summary(),
        "automation_notices": dl_queue.automation_notices(),
    })


@router.get("/queue/{qid}/progress")
async def download_progress(qid: str, claims: dict = Depends(require_auth)):
    row = dl_queue.get_public_item(qid)
    requester = str(claims.get("sub") or "").casefold()
    if not row or (claims.get("role") != "admin" and (not requester or requester not in {
        user.casefold() for user in dl_queue._requester_list(row)
    })):
        raise HTTPException(status_code=404, detail="Download not found")
    state = str(row.get("ui_state") or "queued")
    if str(row.get("status") or "").lower() == "cancelled":
        state = "cancelled"
    elif state == "review" and awaiting_auto_move(qid):
        state = "importing"
    return JSONResponse({"state": state, "percent": row.get("progress") or 0},
                        headers={"Cache-Control": "no-store"})


@router.post("/queue/{qid}/cancel")
async def cancel_download(qid: str, _: None = Depends(require_auth)):
    if qid in _PROCESSING:
        raise HTTPException(status_code=409, detail="This download is being moved into your library")
    ok = await dl_queue.cancel(qid, delete_data=True)
    if not ok:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True})


@router.post("/queue/{qid}/pause")
async def pause_download(qid: str, _: None = Depends(require_auth)):
    try:
        item = await dl_queue.pause(qid)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Transmission could not pause this download: {e}")
    if item is None:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True, "id": qid, "paused": True, "item": item})


@router.post("/queue/{qid}/resume")
async def resume_download(qid: str, _: None = Depends(require_auth)):
    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    status = str(entry.get("status") or "").lower()
    if status not in ("paused", "stopped", "stalled"):
        return JSONResponse({"success": True, "id": qid, "active": True, "item": dl_queue.get_public_item(qid)})
    ok = await dl_queue.resume(qid)
    if not ok:
        raise HTTPException(status_code=409, detail="Torrent could not be resumed in Transmission")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True, "id": qid, "resumed": True, "item": dl_queue.get_public_item(qid)})


@router.post("/queue/{qid}/retry")
async def retry_download(qid: str, _: None = Depends(require_auth)):
    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    status = str(entry.get("status") or "").lower()
    progress = float(entry.get("progress") or 0)
    if status in ("moved", "completed", "done"):
        raise HTTPException(status_code=409, detail="Download already moved to the library")
    if status in ("paused", "stopped", "stalled") and progress < 100.0:
        ok = await dl_queue.resume(qid)
        if not ok:
            raise HTTPException(status_code=409, detail="Torrent could not be resumed in Transmission")
        activity_router.invalidate_alerts_cache()
        return JSONResponse({"success": True, "id": qid, "resumed": True, "item": dl_queue.get_item(qid)})
    if status in ("staging_missing", "finalising"):
        if entry.get("move_interrupted"):
            await dl_queue.recover_interrupted_move(qid)
        else:
            await dl_queue.reconcile_once()
        activity_router.invalidate_alerts_cache()
        return JSONResponse({"success": True, "id": qid, "reconciled": True})
    if status in ("queued", "downloading"):
        # Retry is intentionally idempotent for active work. Older cached
        # clients may still issue several kickstart requests after queuing.
        return JSONResponse({"success": True, "id": qid, "active": True, "item": entry})
    if status not in ("failed", "cancelled"):
        raise HTTPException(status_code=409, detail="Only failed/cancelled items can be retried")
    new_entry = await dl_queue.retry_existing(qid)
    if not new_entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True, "id": new_entry["id"], "retried": True})


@router.post("/queue/{qid}/automation-failure")
async def automation_failure(qid: str, req: Request, _: None = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    result = await dl_queue.record_automation_failure(qid, str(body.get("reason") or "Automatic import failed"))
    if not result:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse(result)


@router.post("/queue/{qid}/cleanup-transmission")
async def cleanup_transmission_record(qid: str, claims: dict = Depends(require_auth)):
    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    result = await dl_queue.cleanup_transmission(qid)
    if result == "not_found":
        raise HTTPException(status_code=404, detail="Queue item not found")
    if result == "invalid_status":
        raise HTTPException(status_code=409, detail="Only moved downloads can be cleaned up")
    if result == "failed":
        raise HTTPException(status_code=502, detail="Transmission cleanup failed")
    owner = claims.get("sub") or claims.get("display_name") or "system"
    activity_service.log_event(
        owner,
        "torrent",
        "Transmission cleaned up",
        entry.get("title") or entry.get("display_title") or "Moved torrent",
        "ok",
        {"queue_id": qid, "transmission_id": entry.get("transmission_id")},
    )
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True, "id": qid, "cleaned": result == "cleaned", "noop": result == "noop"})


@router.get("/queue/{qid}/doctor")
async def doctor_download(qid: str, _: None = Depends(require_auth)):
    diagnosis = await dl_queue.diagnose(qid)
    if not diagnosis:
        raise HTTPException(status_code=404, detail="Queue item not found")
    return JSONResponse(diagnosis)


@router.post("/queue/{qid}/restore")
async def restore_download(qid: str, _: None = Depends(require_auth)):
    ok = await dl_queue.restore_history(qid)
    if not ok:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True, "id": qid, "restored": True})


@router.delete("/queue/{qid}")
async def delete_download(qid: str, _: None = Depends(require_auth)):
    if qid in _PROCESSING:
        raise HTTPException(status_code=409, detail="This download is being moved into your library")
    ok = await dl_queue.delete(qid)
    if not ok:
        raise HTTPException(status_code=404, detail="Queue item not found")
    activity_router.invalidate_alerts_cache()
    return JSONResponse({"success": True})


@router.get("/prepare/{qid}")
async def prepare(qid: str, _: None = Depends(require_auth)):
    return JSONResponse(await _prepare_payload(qid))


async def _prepare_payload(qid: str, mark_reviewed: bool = True) -> dict:
    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    if entry.get("status") not in ("ready", "ready_for_review"):
        raise HTTPException(status_code=409, detail="Torrent not finished downloading yet")

    staging_dir = Path(entry["staging_dir"])
    if not staging_dir.exists():
        raise HTTPException(status_code=404, detail="Staging directory missing")
    if mark_reviewed:
        await dl_queue.mark_reviewed(qid)
        activity_router.invalidate_alerts_cache()

    files = _collect_files(staging_dir)
    detected_seasons = _detect_seasons(files)
    raw_title = entry.get("title") or ""
    clean_title = _clean_title(raw_title)   # strip brackets, season markers, quality markers
    raw_year = _extract_year(raw_title)
    clean_title, fallback_year = _split_title_year(clean_title, raw_year)
    stored_cat = _normalise_dest_type(str(entry.get("category") or ""))
    guessed_cat = _guess_category(raw_title, files)
    if guessed_cat == "tv":
        category = "tv"
    elif stored_cat in {"movies", "tv", "music", "audiobooks", "books"}:
        category = stored_cat
    else:
        category = guessed_cat
    show_guess, season_guess = _guess_tv_show_season(raw_title)
    if show_guess:
        show_guess, _ = _split_title_year(show_guess, fallback_year)
    suggested: dict = {"kind": category}
    candidates: list = []
    tmdb_debug = ""
    metadata_query = ""
    metadata_provider = ""

    audio_only = any(f["ext"] in _ALLOWED_AUDIO_EXT for f in files) and not any(f["ext"] in _ALLOWED_VIDEO_EXT for f in files)
    if stored_cat == "books" and audio_only and not any(f["ext"] in _ALLOWED_BOOK_EXT for f in files):
        # Audiobook releases are sometimes queued by an ebook search because
        # their titles contain "Book N". The payload is authoritative: an MP3/
        # M4B-only release belongs in Audiobooks and must never reach the Books
        # file validator.
        category = "audiobooks"
        suggested["kind"] = "audiobooks"
    should_probe_audiobook = category == "audiobooks" or (
        audio_only and guessed_cat == "music" and stored_cat not in {"movies", "tv", "music"}
    )
    if should_probe_audiobook:
        queued_title = str(entry.get("media_title") or "").strip()
        queued_author = str(entry.get("media_author") or "").strip()
        queued_year = str(entry.get("media_year") or "").strip()
        queued_cover = str(entry.get("media_cover_url") or "").strip()
        audiobook_query = " ".join(value for value in (queued_title, queued_author) if value).strip() or raw_title
        metadata_query = audiobook_query
        metadata_provider = "Open Library metadata + Google Books cover"
        audiobook_candidates, audiobook_score = await _audiobook_metadata(audiobook_query)
        if category == "audiobooks" or audiobook_score >= 3.5:
            category = "audiobooks"
            suggested["kind"] = "audiobooks"
            suggested["title"] = queued_title or _clean_audiobook_query(raw_title) or clean_title
            if queued_author:
                suggested["author"] = queued_author
            if queued_year:
                suggested["year"] = queued_year
            if queued_cover:
                suggested["coverUrl"] = queued_cover
                suggested["posterUrl"] = queued_cover
            # Catalog data wins for fields the selected dropdown did not
            # provide, while the user's chosen identity stays authoritative.
            if audiobook_candidates and audiobook_score >= 1.8:
                candidates = audiobook_candidates
                best = audiobook_candidates[0]
                if not queued_title and best.get("title"):
                    suggested["title"] = best["title"]
                if not queued_author and best.get("author"):
                    suggested["author"] = best["author"]
                if not queued_year and best.get("year"):
                    suggested["year"] = best["year"]
                if best.get("isbn"):
                    suggested["isbn"] = best["isbn"]
                if not queued_cover and (best.get("coverUrl") or best.get("posterUrl")):
                    suggested["coverUrl"] = best.get("coverUrl") or best.get("posterUrl")
                    suggested["posterUrl"] = best.get("posterUrl") or best.get("coverUrl")

    if category == "books":
        ebook_candidates, ebook_score, ebook_hints = await _ebook_metadata(raw_title)
        metadata_query = ebook_hints.get("query") or ""
        metadata_provider = "Open Library metadata + Google Books cover"
        if ebook_hints.get("title"):
            suggested["title"] = ebook_hints["title"]
        if ebook_hints.get("author"):
            suggested["author"] = ebook_hints["author"]
        # A full title match is already strong enough without an author; the
        # extra author overlap pushes exact editions well above this threshold.
        if ebook_candidates and ebook_score >= 2.8:
            candidates = ebook_candidates
            suggested.update(ebook_candidates[0])

    # Use the clean show name for TV search, clean title for movies
    tmdb_query = show_guess or clean_title

    if category == "movies":
        year = fallback_year
        results, tmdb_debug = await tmdb.search_movie(clean_title, year)
        for m in results:
            year = (m.get("release_date") or "")[:4] or None
            candidates.append({
                "source": "tmdb", "kind": "movie", "type": "movie",
                "id": m.get("id"), "tmdb_id": m.get("id"),
                "title": m.get("title"), "name": m.get("title"),
                "year": year, "release_date": m.get("release_date") or "",
                "label": tmdb.movie_label(m),
            })
        if candidates:
            suggested.update(candidates[0])

    elif category == "tv":
        queued_title = str(entry.get("media_title") or "").strip()
        title = queued_title or tmdb_query
        year = _tv_import_year(entry, raw_title)
        results, tmdb_debug = await tmdb.search_tv(title)
        for t in results:
            if not isinstance(t, dict) or not t.get("id") or not t.get("name"):
                continue
            first_year = (t.get("first_air_date") or "")[:4] or None
            candidates.append({
                "source": "tmdb", "kind": "tv", "type": "tv",
                "id": t.get("id"), "tmdb_id": t.get("id"),
                "show": t.get("name"), "title": t.get("name"), "name": t.get("name"),
                "year": first_year, "first_air_date": t.get("first_air_date") or "",
                "label": tmdb.tv_label(t),
            })
        suggested.update({"title": title, "year": year or None})
        match = _confident_tv_match(candidates, title, year)
        if match:
            suggested.update(match)
            candidates.remove(match)
            candidates.insert(0, match)
        season_default = season_guess
        if len(detected_seasons) == 1 and season_default not in detected_seasons:
            season_default = detected_seasons[0]
        elif season_default is None and detected_seasons:
            season_default = detected_seasons[0]
        suggested["season"] = season_default or 1

    # Build file list with a strict sample flag for the frontend. Release group
    # tags such as EZTV/RARBG/YIFY should not make real episodes removable.
    file_list = []
    has_primary_book = category == "books" and any(f["ext"] in _PRIMARY_BOOK_EXT for f in files)
    for f in files:
        name_lower = f["rel"].lower()
        is_episode = bool(re.search(r"\bS\d{1,2}E\d{1,3}\b", name_lower, re.I))
        is_sample = bool(re.search(r"(^|[._\-\s/])sample([._\-\s/]|$)", name_lower, re.I)) and not is_episode
        default_action = f["default_action"]
        if has_primary_book and f["ext"] in _TEXT_SIDE_EXT:
            # Release notes and promotional text often sit beside the real
            # EPUB/PDF. Keep text as a book only when it is the sole format.
            default_action = "delete"
        if category == "audiobooks" and f["ext"] in {".jpg", ".jpeg", ".png"} and re.search(r"(^|/)(cover|folder|front)[._\-\s]", name_lower):
            default_action = "keep"
        file_list.append({
            "rel": f["rel"],
            "name": Path(f["rel"]).name,
            "size": f["size"],
            "ext": f.get("ext") or Path(f["rel"]).suffix.lower(),
            "default_action": default_action,
            "is_sample": is_sample,
        })

    # Prefer TMDB title → _clean_title fallback (strips brackets/season markers/codecs)
    final_title = suggested.get("title") or suggested.get("show") or clean_title
    final_title, final_year = _split_title_year(final_title, suggested.get("year") or fallback_year)

    return {
        "success": True,
        "id": qid,
        "title": raw_title,
        "category": category,
        "files": file_list,
        "suggested": suggested,
        "candidates": candidates,
        # Frontend-expected flat aliases
        "tmdb_matches": candidates,
        "suggested_dest": _normalise_dest_type(str(suggested.get("kind") or category)),
        "suggested_title": final_title,
        "suggested_year": suggested.get("year") or final_year,
        "suggested_author": suggested.get("author") or "",
        "suggested_cover_url": suggested.get("coverUrl") or suggested.get("posterUrl") or "",
        "suggested_isbn": suggested.get("isbn") or "",
        "metadata_query": metadata_query,
        "metadata_provider": metadata_provider,
        "tmdb_debug": tmdb_debug,
        # Seasons detected across the staged files — lets the UI show
        # "N seasons detected" and decide whether auto-split is useful.
        "seasons": detected_seasons,
    }


@router.post("/process")
async def process(req: Request, claims: dict = Depends(require_auth)):
    """Move downloaded files from staging to final destination."""
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    return await _process_guarded(body, claims)


_PROCESSING: set[str] = set()
_MOVE_FILES_LOCK = asyncio.Lock()
_TV_IMPORT_LOCK = asyncio.Lock()


async def _process_guarded(body: dict, claims: dict):
    """One move per download at a time, whether a person or auto-move started it."""
    qid = str(body.get("id") or "").strip()
    if qid and qid in _PROCESSING:
        raise HTTPException(status_code=409, detail="This download is already being moved")
    if qid:
        _PROCESSING.add(qid)
    try:
        if _normalise_dest_type(str(body.get("dest_type") or "")) == "tv":
            async with _TV_IMPORT_LOCK:
                return await _process_body(body, claims)
        return await _process_body(body, claims)
    except Exception:
        if (dl_queue.get_item(qid) or {}).get("status") == "moving":
            await dl_queue.recover_interrupted_move(qid)
        raise
    finally:
        _PROCESSING.discard(qid)


def _library_episode_numbers(show_dir: Path, title: str, year: str, tmdb_id: str) -> set[tuple[int, int]]:
    """Check the destination and same-title folders even before Jellyfin scans."""
    parent = show_dir.parent
    if not parent.exists():
        return set()
    wanted = _title_key(title)
    series_dirs = {show_dir}
    for folder in parent.iterdir():
        tags = {name.casefold(): value for name, value in _TV_PROVIDER_TAG_RE.findall(folder.name)}
        if tmdb_id and tags.get("tmdbid"):
            if tmdb_id == tags["tmdbid"]:
                series_dirs.add(folder)
            continue
        folder_title, folder_year = _split_title_year(_TV_PROVIDER_TAG_RE.sub("", folder.name).strip())
        if _title_key(folder_title) == wanted and (not year or not folder_year or str(folder_year) == year):
            series_dirs.add(folder)
    episodes = set()
    for folder in series_dirs:
        if not folder.is_dir() or not folder.resolve().is_relative_to(parent.resolve()):
            continue
        for file in folder.rglob("*"):
            if file.suffix.lower() not in _ALLOWED_VIDEO_EXT or not file.is_file():
                continue
            rel = file.relative_to(folder).as_posix()
            explicit = _numbered_episodes(rel)
            if explicit:
                episodes.update(explicit)
            elif not _AUTO_MOVE_EXTRAS_DIR_RE.search(str(file.parent.relative_to(folder))):
                season, episode = _media_episode_from_rel(rel)
                if season is not None and episode is not None:
                    episodes.add((season, episode))
    return episodes


def _is_episode_span(numbers: set[tuple[int, int]]) -> bool:
    season, first = min(numbers)
    last_season, last = max(numbers)
    return season == last_season and len(numbers) == last - first + 1


def _episode_label(number: tuple[int, int]) -> str:
    season, episode = number
    return f"S{season:02d}E{episode:02d}"


async def _process_body(body: dict, claims: dict):
    qid = (body.get("id") or "").strip()
    if not qid:
        raise HTTPException(status_code=400, detail="id required")

    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    if entry.get("status") not in ("ready", "ready_for_review"):
        raise HTTPException(status_code=409, detail="Torrent not finished downloading yet")

    staging_dir = Path(entry["staging_dir"])
    if not staging_dir.exists():
        raise HTTPException(status_code=404, detail="Staging directory missing")
    files = _collect_files(staging_dir)
    settings = get_settings()
    dest_type = _normalise_dest_type(str(body.get("dest_type") or "movies"))
    if (
        dest_type == "books"
        and any(f.get("ext") in _ALLOWED_AUDIO_EXT for f in files)
        and not any(f.get("ext") in (_ALLOWED_BOOK_EXT | _ALLOWED_VIDEO_EXT) for f in files)
    ):
        # Be forgiving for already-downloaded legacy rows whose review form
        # still says Books. Route audio-only payloads to the audiobook library.
        dest_type = "audiobooks"
    dest_map = {
        "movies": settings.final_movies_dir,
        "tv": settings.final_tv_dir,
        "music": settings.final_music_dir,
        "audiobooks": settings.final_audiobooks_dir,
        "books": settings.final_books_dir,
        "youtube": settings.youtube_base_dir,
        "other": getattr(settings, "media_root_dir", settings.staging_base_dir.parent),
    }
    dest_base = dest_map.get(dest_type, settings.final_movies_dir)

    # A Books approval may also choose its post-import destination. Existing
    # clients that omit delivery_target retain the deferred choice stored when
    # the torrent was queued; the Transfers page sends it explicitly so users
    # can change or clear that choice at approval time.
    delivery_target = str(body.get("delivery_target") or "").strip().lower()
    delivery_override = None
    if dest_type == "books" and "delivery_target" in body:
        if delivery_target not in {"library", "kindle", "kobo", "friend"}:
            raise HTTPException(status_code=400, detail="Invalid book delivery target")
        jellyfin_id = str(claims.get("jellyfin_id") or "").strip()
        delivery_override = {
            "kindle_user_id": "",
            "kindle_email": "",
            "kindle_requested": False,
            "kobo_device_ids": "",
        }
        if delivery_target == "kindle":
            if not jellyfin_id:
                raise HTTPException(status_code=400, detail="A linked Jellyfin account is required for Kindle delivery")
            from app.auth import kindle_store as _kindle_store
            linked = _kindle_store.get_emails(jellyfin_id)
            if not linked:
                raise HTTPException(status_code=400, detail="Link a Kindle address before approving this transfer")
            requested_raw = str(body.get("kindle_email") or "").strip()
            requested = _kindle_store.normalize_email(requested_raw)
            if bool(body.get("kindle_send_all")):
                selected_email = "__all__"
            elif requested and requested in linked:
                selected_email = requested
            elif requested_raw:
                raise HTTPException(status_code=400, detail="Kindle address is not linked to your account")
            else:
                selected_email = linked[0]
            delivery_override.update({
                "kindle_user_id": jellyfin_id,
                "kindle_email": selected_email,
                "kindle_requested": True,
            })
        elif delivery_target == "kobo":
            if not jellyfin_id:
                raise HTTPException(status_code=400, detail="A linked Jellyfin account is required for Kobo delivery")
            from app.auth import kobo_store as _kobo_store
            requested_ids = body.get("kobo_device_ids") or []
            if not isinstance(requested_ids, list):
                raise HTTPException(status_code=400, detail="kobo_device_ids must be a list")
            owned_ids = {device["id"] for device in _kobo_store.list_devices(jellyfin_id)}
            valid_ids = [value for value in requested_ids if isinstance(value, str) and value in owned_ids]
            if not valid_ids:
                raise HTTPException(status_code=400, detail="Pair a Kobo before approving this transfer")
            delivery_override.update({
                "kindle_user_id": jellyfin_id,
                "kobo_device_ids": ",".join(valid_ids),
            })

    # Subfolder name — prefer user-edited title, then custom_subfolder, then entry title
    user_title = (body.get("title") or "").strip()
    user_custom = (body.get("custom_subfolder") or "").strip()
    user_year = body.get("year")
    series_match = {}
    if dest_type in {"movies", "tv"}:
        title_for_year = user_title or ("" if user_custom else (entry.get("title") or entry.get("transmission_name") or ""))
        clean_user_title, clean_user_year = _split_title_year(title_for_year, user_year)
        if clean_user_title:
            user_title = clean_user_title
        if clean_user_year:
            user_year = clean_user_year
    selected_id = str(body.get("tmdb_id") or "")
    if dest_type == "tv" and not user_custom and re.fullmatch(r"[1-9][0-9]{0,9}", selected_id):
        details, status = await tmdb.details("tv", int(selected_id))
        match_title = str(details.get("name") or "")
        match_year = str(details.get("first_air_date") or "")[:4]
        if (status == "ok" and str(details.get("id")) == selected_id
                and _title_key(user_title) in {_title_key(match_title), _title_key(str(details.get("original_name") or ""))}
                and (not user_year or str(user_year) == match_year)):
            series_match = {"title": match_title, "year": match_year, "tmdb_id": int(selected_id)}
            user_year = user_year or match_year
    if dest_type == "audiobooks":
        book_name = user_title or entry.get("title") or entry.get("transmission_name") or "Unknown"
        if user_year and user_title:
            book_name = f"{user_title} ({user_year})"
        author_name = (body.get("audiobook_author") or "").strip()
        if author_name:
            show_dir = dest_base / _safe_title(author_name, max_len=100) / _safe_title(book_name)
        else:
            show_dir = dest_base / _safe_title(book_name)
    elif dest_type == "books":
        book_name = user_title or entry.get("title") or entry.get("transmission_name") or "Unknown"
        book_stem = f"{book_name} ({user_year})" if user_year and user_title else book_name
        author_name = (body.get("book_author") or body.get("audiobook_author") or "").strip()
        show_dir = dest_base / _safe_title(author_name, max_len=100) if author_name else dest_base
    else:
        subfolder_name = user_custom or user_title or entry.get("title") or "Unknown"
        if user_year and user_title and not user_custom:
            subfolder_name = f"{user_title} ({user_year})"
        subfolder = _safe_title(subfolder_name)
        show_dir = dest_base / subfolder

    # TV destination: optionally auto-split each episode into its own
    # Season XX folder based on the season detected in its path. When
    # auto-split is off (or a file has no detectable season), everything
    # falls back to the single user-chosen season.
    is_tv = dest_type == "tv"
    default_season = int(body["season"]) if is_tv and body.get("season") not in (None, "") else int(is_tv)
    auto_split = bool(body.get("tv_auto_split")) and is_tv

    keep_rels: list = body.get("keep_files") or []
    del_rels: list = body.get("delete_files") or []
    if not keep_rels:
        keep_rels = [f["rel"] for f in files if f["default_action"] == "keep"]
    if dest_type in {"movies", "tv", "music", "audiobooks", "youtube"}:
        # Text files are never media for these libraries; whatever the client
        # ticked, they are spam and get deleted with the staging folder.
        keep_rels = [r for r in keep_rels if Path(str(r)).suffix.lower() not in _TEXT_SIDE_EXT]
        if not keep_rels:
            raise HTTPException(status_code=400, detail="Select at least one media file to keep")
    keep_rels_set = set(keep_rels)
    if dest_type == "books":
        selected = [f for f in files if f["rel"] in keep_rels_set]
        invalid = [f["rel"] for f in selected if f.get("ext") not in _ALLOWED_BOOK_EXT | _ALLOWED_BOOK_SIDECAR_EXT]
        if invalid:
            raise HTTPException(status_code=400, detail=f"Unsupported Books file selected: {invalid[0]}")
        if not any(f.get("ext") in _ALLOWED_BOOK_EXT for f in selected):
            raise HTTPException(status_code=400, detail="Select at least one ebook file")
    kept_video_rels = [
        f["rel"] for f in files
        if f["rel"] in keep_rels_set and (f.get("ext") or Path(f["rel"]).suffix.lower()) in _ALLOWED_VIDEO_EXT
    ]
    title_season, title_episode = _episode_from_rel(
        entry.get("title") or entry.get("transmission_name") or entry.get("original_title") or ""
    )
    explicit_episode_request = int(entry.get("requested_season") or 0) > 0 and int(entry.get("requested_episode") or 0) > 0
    requested_season = int(entry.get("requested_season") or title_season or 0)
    requested_episode = int(entry.get("requested_episode") or title_episode or 0)
    if is_tv and requested_season > 0 and requested_episode > 0:
        if len(kept_video_rels) != 1:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"This request is for S{requested_season:02d}E{requested_episode:02d}, but the payload contains "
                    f"{len(kept_video_rels)} video files. Nothing was moved; choose an exact episode source."
                ),
            )
        if len(_numbered_episodes(kept_video_rels[0])) > 1:
            raise HTTPException(409, "This request is for one episode, but the video contains a labelled episode range.")
        detected = _media_episode_from_rel(kept_video_rels[0], requested_season)
        detected_exact = bool(detected and detected[0] is not None and detected[1] is not None)
        if (explicit_episode_request and detected != (requested_season, requested_episode)) or (
            not explicit_episode_request and detected_exact and detected != (requested_season, requested_episode)
        ):
            actual = f"S{detected[0]:02d}E{detected[1]:02d}" if detected_exact else "an unverified episode"
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Downloaded payload is {actual}, but this request is for "
                    f"S{requested_season:02d}E{requested_episode:02d}. Nothing was moved; choose another source."
                ),
            )
    tv_destinations = {}
    if is_tv:
        planned = set()
        for rel in kept_video_rels:
            numbers = _numbered_episodes(rel)
            if numbers and not _is_episode_span(numbers):
                raise HTTPException(409, "A file claims a nonconsecutive or cross-season episode range. Nothing was moved.")
            if len(_filename_seasons(rel) | _folder_seasons(rel)) > 1:
                raise HTTPException(409, "A season folder and filename disagree. Nothing was moved.")
            season_hint = _season_from_rel(rel)
            if not auto_split and season_hint is not None and season_hint != default_season:
                raise HTTPException(409, "The selected season disagrees with a video filename or folder. Nothing was moved.")
            season, episode = _media_episode_from_rel(rel, default_season)
            if episode is None and len(kept_video_rels) == 1 and title_episode is not None:
                episode = title_episode
                season = title_season if title_season is not None else default_season
            if season is None or episode is None:
                continue
            numbers = numbers or {(season, episode)}
            overlap = planned & numbers
            if overlap:
                raise HTTPException(409, f"Two files claim {_episode_label(min(overlap))}. Nothing was moved.")
            planned.update(numbers)
            tv_destinations[rel] = (season, episode, max(numbers)[1])
        if planned:
            series_title = user_title or _split_title_year(show_dir.name, None)[0] or show_dir.name
            series_year = str(user_year or "")
            series_id = str(series_match.get("tmdb_id") or "")
            duplicate = await asyncio.to_thread(_library_episode_numbers, show_dir, series_title, series_year, series_id)
            indexed = await jellyfin.series_episode_numbers(series_title, exact=True, year=series_year, tmdb_id=series_id)
            duplicate.update((season, episode) for season, episodes in indexed.items() for episode in episodes)
            conflicts = sorted(planned & duplicate)
            if conflicts:
                labels = ", ".join(map(_episode_label, conflicts[:8]))
                if len(conflicts) > 8:
                    labels += f" and {len(conflicts) - 8} more"
                raise HTTPException(409, f"Already in your library: {labels}. Nothing was moved.")
    await dl_queue.mark_moving(qid, len(keep_rels))

    def _dest_dir_for(rel: str) -> Path:
        if not is_tv:
            return show_dir
        if rel in tv_destinations:
            return show_dir / f"Season {tv_destinations[rel][0]:02d}"
        season = default_season
        if auto_split:
            detected = _season_from_rel(rel)
            if detected is not None:
                season = detected
        if len(kept_video_rels) == 1 and rel in kept_video_rels and _season_from_rel(rel) is None and title_season is not None:
            season = title_season
        return show_dir / f"Season {season:02d}"

    def _dest_name_for(rel: str) -> str:
        if is_tv:
            season = default_season
            if auto_split:
                detected = _season_from_rel(rel)
                if detected is not None:
                    season = detected
            fallback_episode = None
            if len(kept_video_rels) == 1 and rel in kept_video_rels:
                fallback_episode = title_episode
                if title_season is not None:
                    season = title_season
            show_name = user_title or _split_title_year(show_dir.name, None)[0] or show_dir.name
            if rel in tv_destinations:
                season, first, last = tv_destinations[rel]
                label = _episode_label((season, first))
                if last > first:
                    label += f"-E{last:02d}"
                return f"{_safe_title(show_name, max_len=120)} {label}{Path(rel).suffix.lower()}"
            return _canonical_tv_filename(rel, season, fallback_episode, show_name) or Path(rel).name
        if dest_type == "movies" and len(kept_video_rels) == 1:
            return _canonical_movie_filename(rel, show_dir.name) or Path(rel).name
        if dest_type == "books" and Path(rel).suffix.lower() in _ALLOWED_BOOK_EXT:
            return f"{_safe_title(book_stem, max_len=180)}{Path(rel).suffix.lower()}"
        return Path(rel).name

    moved: list[str] = []
    errors: list[str] = []

    for rel in keep_rels:
        try:
            src = _resolve_under(staging_dir, rel)
            if not src.is_file():
                continue
            # Keep allocation and the move exclusive across imports so two
            # requests for the same title cannot select the same filename.
            async with _MOVE_FILES_LOCK:
                dst = _dest_dir_for(rel) / _dest_name_for(rel)
                if rel in tv_destinations:
                    if dst.exists():
                        raise FileExistsError(f"{dst.name} already exists")
                else:
                    dst = _allocate_unique_path(dst)
                dst.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(_move_file, src, dst)
            moved.append(str(dst))
            await dl_queue.record_moved_file(qid, str(dst))
        except Exception as e:
            errors.append(f"{rel}: {e}")

    if dest_type == "audiobooks" and moved and not any(Path(path).suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"} for path in moved):
        cover_path = await _save_audiobook_cover(
            str(body.get("cover_url") or entry.get("media_cover_url") or ""),
            show_dir,
        )
        if cover_path:
            moved.append(cover_path)

    if not moved:
        # Nothing reached the library: keep the download in staging so it can be processed again.
        errors = errors or ["The selected staging files are no longer available"]
        await dl_queue.mark_move_failed(qid, errors)
        raise HTTPException(status_code=500, detail=f"Could not move the files into the library: {errors[0][:200]}")

    # Remove staging directory (kept files already moved, rest is junk). A partial move keeps it,
    # so the files that failed are still there to retry.
    try:
        if not errors:
            await asyncio.to_thread(shutil.rmtree, staging_dir, ignore_errors=True)
    except Exception as e:
        logger.warning("Failed to remove staging dir %s: %s", staging_dir, e)

    scan_warning = ""
    if series_match and moved:
        try:
            if show_dir.resolve().is_relative_to(dest_base.resolve()):
                await asyncio.to_thread(jellyfin.write_series_nfo, show_dir, **series_match)
        except OSError:
            logger.warning("Could not save TV series identity in %s", show_dir, exc_info=True)
            scan_warning = "Episodes moved, but Jellyfin’s series metadata file could not be saved."

    # Trigger library rescan in the background — don't make the user wait.
    # Jellyfin gets a double-scan (scan, wait for completion, scan again):
    # freshly-moved shows often need a second pass before seasons/playback
    # resolve correctly.
    if dest_type in ("movies", "tv"):
        asyncio.create_task(jellyfin.refresh_library_twice())
    elif dest_type == "music":
        asyncio.create_task(navidrome.start_scan())

    if dest_type == "audiobooks" and moved:
        from app.services.books import audiobook_access

        owners = entry.get("requested_by_users") or [entry.get("requested_by") or claims.get("sub") or ""]
        await asyncio.to_thread(audiobook_access.record, moved, owners)
    prior = [path for path in entry.get("moved_paths") or [] if Path(path).is_file()]
    await dl_queue.mark_moved(qid, str(show_dir), list(dict.fromkeys([*prior, *moved])), errors)
    activity_router.invalidate_alerts_cache()

    audiobookshelf_scan = None
    book_delivery = None
    if dest_type == "audiobooks" and moved and not errors:
        audiobookshelf_scan = await audiobookshelf.scan_library()
        await dl_queue.record_audiobookshelf_scan(qid, audiobookshelf_scan)
        if not audiobookshelf_scan.get("ok"):
            scan_warning = "Audiobook moved successfully, but Audiobookshelf scan failed."
    elif dest_type == "books" and moved and not errors:
        book_delivery = await dl_queue.deliver_approved_book_files(
            qid,
            moved,
            delivery_override=delivery_override,
        )
        initial_user = entry.get("requested_by") or claims.get("sub") or "unknown"
        initial_display = claims.get("display_name") if initial_user == claims.get("sub") else initial_user
        for moved_path in moved:
            path = Path(moved_path)
            if path.suffix.lower() not in _ALLOWED_BOOK_EXT:
                continue
            try:
                rel = str(path.relative_to(settings.final_books_dir))
            except Exception:
                rel = path.name
            book_activity.record(rel, path.stem, "library_download", initial_user, initial_display or initial_user)
            if int((book_delivery or {}).get("kindle_sent") or 0) > 0:
                book_activity.record(
                    rel, path.stem, "kindle", claims.get("sub") or "unknown", claims.get("display_name") or "",
                    target="Kindle delivery",
                )
            if int((book_delivery or {}).get("kobo_ready") or 0) + int((book_delivery or {}).get("kobo_waiting") or 0) > 0:
                book_activity.record(
                    rel, path.stem, "kobo", claims.get("sub") or "unknown", claims.get("display_name") or "",
                    target="Kobo delivery",
                )

    moved_item = next((item for item in dl_queue.all_items("moved") if item.get("id") == qid), None)

    return JSONResponse({
        "success": True,
        "moved": moved,
        "errors": errors,
        "dest_dir": str(show_dir),
        "item": moved_item,
        "audiobookshelf_scan": audiobookshelf_scan,
        "book_delivery": book_delivery,
        "delivery_target": delivery_target or None,
        "warning": scan_warning,
    })


# ── Server-side auto-move ────────────────────────────────────────────────────
# Finished movie/TV downloads are moved without a person opening the review
# screen, but only when every part of the move is unambiguous. Anything else
# stays in review exactly as before.

_AUTO_MOVE_INTERVAL = 60
_AUTO_MOVE_MIN_MOVIE_BYTES = 300 * 1024 * 1024
_AUTO_MOVE_SKIPPED: dict[str, tuple[str, str]] = {}
_AUTO_MOVE_CHECKING: set[str] = set()
_READY_STATUSES_FOR_AUTO = {"ready", "ready_for_review"}
_TITLE_STOPWORDS = {"the", "a", "an", "and", "of"}
_AUTO_MOVE_EXTRAS_DIR_RE = re.compile(
    r"(^|/)(extras?|featurettes?|bonus(es)?|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes|interviews|trailers|shorts|other)(/|$)",
    re.I,
)


def _title_key(value: str) -> str:
    value = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode().lower()
    value = value.replace("&", " and ")
    words = re.findall(r"[a-z0-9]+", value)
    return " ".join(w for w in words if w not in _TITLE_STOPWORDS)


def _tv_import_year(entry: dict, release: str) -> str:
    year = str(entry.get("media_year") or "").strip()
    return year if re.fullmatch(r"(?:19|20)\d{2}", year) else str(_extract_year(release) or "")


def _confident_tv_match(candidates: list[dict], title: str, year: str) -> dict | None:
    title_key = _title_key(title)
    if not title_key:
        return None
    exact = [row for row in candidates if _title_key(str(row.get("title") or "")) == title_key
             and (not year or str(row.get("year") or "") == year)]
    return exact[0] if len(exact) == 1 else None


def _auto_book_move_plan(entry: dict, prep: dict, dest: str) -> tuple[Optional[dict], str]:
    """Use the same guarded mover for books, even when no browser is open."""
    files = prep.get("files") or []
    media_ext = _ALLOWED_AUDIO_EXT if dest == "audiobooks" else _PRIMARY_BOOK_EXT
    sidecars = _ALLOWED_BOOK_SIDECAR_EXT | {".gif", ".cue", ".m3u", ".m3u8", ".txt", ".sfv", ".md5", ".url", ".torrent"}
    # Check the entire payload: default-unchecked unknown files must not be
    # silently deleted by a confident import of the remaining files.
    unknown = [f for f in files if f.get("ext") not in media_ext | sidecars]
    if unknown:
        return None, f"Unsupported file needs review: {unknown[0]['rel']}"
    media = [f for f in files if f.get("ext") in media_ext and not f.get("is_sample")]
    if not media or (dest == "books" and len(media) != 1):
        return None, "Select one ebook edition." if dest == "books" else "No audiobook audio files found."
    title = str(prep.get("suggested_title") or "").strip()
    author = str(prep.get("suggested_author") or "").strip()
    verified = bool(author or prep.get("suggested_isbn") or prep.get("candidates"))
    if dest == "audiobooks":
        release = _clean_audiobook_query(str(entry.get("title") or ""))
        if re.search(r"\b(collection|omnibus|anthology|complete works)\b|\bbooks?\s+\d+\s*[-–]\s*\d+", release, re.I):
            return None, "This may contain several books; choose the files and title."
        if len([f for f in media if f.get("ext") in {".m4b", ".aax"}]) > 1:
            return None, "Several complete audiobook files need a title/file check."
        parents = {str(Path(f["rel"]).parent) for f in media}
        if len(parents) > 1 and (len({str(Path(parent).parent) for parent in parents}) > 1 or any(
            not re.fullmatch(r"(?:cd|disc|disk|part)\s*\d+", Path(parent).name, re.I) for parent in parents
        )):
            return None, "Audio files span several folders; check that they are one book."
        # A single explicitly requested, titled M4B can be delivered without a
        # catalogue author. Exact title agreement avoids guessing from generic
        # track names, while tolerating translator credits in the release name.
        release_title = re.split(r"\s+[-–—]\s+", release, maxsplit=1)[0].strip()
        file_title = re.split(r"\s+[-–—]\s+", _clean_audiobook_query(Path(media[0]["rel"]).stem), maxsplit=1)[0].strip()
        if (not verified and len(media) == 1 and media[0].get("ext") == ".m4b"
                and _normalise_dest_type(str(entry.get("category") or "")) == "audiobooks"
                and len(_title_key(release_title).split()) >= 2
                and _title_key(release_title) == _title_key(file_title)):
            title, verified = release_title, True
    if not title or not verified:
        return None, "Title/author metadata could not be verified; check the title and files."
    kept = [f["rel"] for f in media]
    kept.extend(f["rel"] for f in files if f.get("ext") in {".jpg", ".jpeg", ".png", ".webp"})
    return {
        "id": entry.get("id"), "dest_type": dest, "title": _safe_title(title),
        "year": prep.get("suggested_year") or None,
        "audiobook_author" if dest == "audiobooks" else "book_author": author,
        "cover_url": prep.get("suggested_cover_url") or "", "keep_files": kept,
        # Omit delivery_target to preserve any Kindle/Kobo choice on the job.
    }, f"{title} (verified {dest} payload)"


def _declared_pack_seasons(title: str, requested_season: int) -> set[int]:
    """Some older whole-series requests record the first season as the request."""
    match = re.search(r"\bSeasons?[ ._-]*(\d{1,2})((?:\s*[-–&+]\s*\d{1,2})+)\b", title, re.I)
    match = match or re.search(r"\bS(\d{1,2})((?:\s*[-–&+]\s*S\d{1,2})+)\b", title, re.I)
    if not match or int(match.group(1)) != requested_season:
        return {requested_season}
    last = max(map(int, re.findall(r"\d+", match.group(2))))
    return set(range(requested_season, last + 1)) if last >= requested_season else {requested_season}


def _auto_move_plan(entry: dict, prep: dict) -> tuple[Optional[dict], str]:
    """Return (process body, reason) when the move is high-confidence, else (None, why not)."""
    dest = _normalise_dest_type(str(prep.get("suggested_dest") or ""))
    if dest in {"books", "audiobooks"}:
        return _auto_book_move_plan(entry, prep, dest)
    if dest not in {"movies", "tv"}:
        return None, "This media type needs manual import."
    files = prep.get("files") or []
    videos = [
        f for f in files
        if f.get("ext") in _ALLOWED_VIDEO_EXT and f.get("default_action") == "keep" and not f.get("is_sample")
    ]
    if not videos:
        return None, "No video file to keep."
    subs = [f["rel"] for f in files if f.get("ext") in _ALLOWED_SUB_EXT and f.get("default_action") == "keep"]

    # The release name has to match the top TMDB result, or the title the
    # user picked when they queued it from PiMedia search.
    raw_title = str(prep.get("title") or entry.get("title") or "")
    suggested = prep.get("suggested") or {}
    candidates = prep.get("candidates") or []
    top = candidates[0] if candidates else {}
    if dest == "tv":
        release_name, _ = _split_title_year(_guess_tv_show_season(raw_title)[0] or _clean_title(raw_title))
    else:
        release_name, _ = _split_title_year(_clean_title(raw_title), _extract_year(raw_title))
    release_key = _title_key(release_name)
    queued_key = _title_key(str(entry.get("media_title") or ""))
    if not release_key:
        return None, "Could not read a title from the release name."
    if dest == "tv":
        if queued_key and queued_key != release_key:
            return None, "The queued series title and release name disagree."
        match = _confident_tv_match(candidates, release_name, _tv_import_year(entry, raw_title))
        if not match:
            return None, "Choose the correct TV series in the import review."
        top = match
        title = str(match["title"])
        source = "TMDB match"
    elif _title_key(str(top.get("title") or "")) == release_key:
        title = str(top.get("title"))
        source = "TMDB match"
    elif queued_key and queued_key == release_key:
        title = str(entry.get("media_title"))
        source = "matches the title you searched"
    else:
        return None, "Title is not a confident match."
    year = top.get("year") if dest == "tv" else (suggested.get("year") or prep.get("suggested_year"))
    if dest == "movies":
        release_year = _extract_year(raw_title)
        if source == "TMDB match" and release_year and top.get("year"):
            try:
                if abs(int(top["year"]) - int(release_year)) > 1:
                    return None, "TMDB year does not match the release."
            except (TypeError, ValueError):
                pass
        elif release_year:
            year = release_year

    body = {"id": entry.get("id"), "dest_type": dest, "title": _safe_title(title), "year": int(year) if str(year or "").isdigit() else None}

    if dest == "movies":
        videos = sorted(videos, key=lambda f: -int(f.get("size") or 0))
        main = videos[0]
        if int(main.get("size") or 0) < _AUTO_MOVE_MIN_MOVIE_BYTES:
            return None, "Movie file is unusually small."
        if len(videos) > 1 and int(videos[1].get("size") or 0) * 3 > int(main.get("size") or 0):
            return None, "Several large videos, cannot tell which is the film."
        # Smaller videos beside the film are extras/featurettes; leave them out.
        body.update({"season": None, "tv_auto_split": False, "keep_files": [main["rel"], *subs]})
        return body, f"{title} ({source})"

    req_season = int(entry.get("requested_season") or 0)
    req_episode = int(entry.get("requested_episode") or 0)
    fallback_season = req_season or int(suggested.get("season") or 1)
    requested_seasons = _declared_pack_seasons(raw_title, req_season) if req_season and not req_episode else {req_season}
    # Unnumbered videos inside an Extras/Featurettes folder are bonus
    # material (like a film's featurettes) and are left out; any other
    # unnumbered video still needs a person.
    numbered = []
    episodes = set()
    for f in videos:
        rel = f["rel"]
        explicit = _numbered_episodes(rel)
        if explicit and not _is_episode_span(explicit):
            return None, "A file claims a nonconsecutive or cross-season episode range."
        if not explicit and _ANIME_BONUS_RE.search(_tv_filename(rel)):
            if _AUTO_MOVE_EXTRAS_DIR_RE.search(str(Path(rel).parent)):
                continue
            return None, "An opening or ending clip needs review before import."
        season_hints = _filename_seasons(rel) | _folder_seasons(rel)
        if len(season_hints) > 1:
            return None, "A season folder and filename disagree."
        ep = _media_episode_from_rel(rel, fallback_season)
        if ep[1] is not None:
            if req_season and ep[0] not in requested_seasons:
                return None, "A file belongs to a different season than the request."
            if not season_hints and (fallback_season != 1 or len(requested_seasons) > 1):
                return None, "Episode numbers without a season may be absolute. Confirm the season in Downloads."
            numbers = explicit or {ep}
            if episodes & numbers:
                return None, "Two files claim the same episode."
            episodes.update(numbers)
            numbered.append(f)
        elif not _AUTO_MOVE_EXTRAS_DIR_RE.search(str(Path(f["rel"]).parent).replace("\\", "/")):
            return None, "Not every TV file has an episode number."
    if not numbered:
        return None, "No numbered episodes found."
    if req_season > 0 and req_episode > 0 and (len(numbered) != 1 or episodes != {(req_season, req_episode)}):
        return None, "Download is not exactly the requested episode."
    body.update({
        "season": fallback_season,
        "tv_auto_split": True,
        "tmdb_id": top.get("tmdb_id") or top.get("id"),
        "keep_files": [f["rel"] for f in numbered] + subs,
    })
    count = len(episodes)
    return body, f"{title}, {count} episode{'s' if count != 1 else ''} ({source})"


async def _verify_anime_episode_numbers(entry: dict, plan: dict) -> str:
    """Check bare anime numbers against TMDB rather than guessing absolute numbering."""
    if str(entry.get("category") or "").casefold() != "anime" or plan["dest_type"] != "tv":
        return ""
    by_season: dict[int, set[int]] = {}
    for rel in plan["keep_files"]:
        if Path(rel).suffix.lower() not in _ALLOWED_VIDEO_EXT or _numbered_episodes(rel):
            continue
        season, episode = _media_episode_from_rel(rel, plan["season"])
        if season is not None and episode is not None:
            by_season.setdefault(season, set()).add(episode)
    for season, wanted in by_season.items():
        tmdb_id = str(plan.get("tmdb_id") or "")
        if not tmdb_id.isdigit():
            return "Could not verify the series metadata for unqualified episode numbers."
        details, source_status = await tmdb.season_details(int(tmdb_id), season)
        published = {row.get("episode_number") for row in details.get("episodes") or []}
        if source_status != "ok" or not wanted.issubset(published):
            return f"Could not verify the unqualified episode numbers for Season {season:02d}."
    return ""


# How long a finished media download may wait for the auto-mover's verdict
# before badges count it as needing review anyway (the loop runs every minute).
_AUTO_MOVE_VERDICT_GRACE = 10 * 60


def _auto_move_signature(entry: dict) -> str:
    return ":".join(str(entry.get(key) or "") for key in ("status", "completed_at", "staging_dir", "media_title", "media_author"))


def awaiting_auto_move(qid: str) -> bool:
    """True while the server auto-mover still owns a finished download.

    Badges skip these while the importer checks the files. New completions
    wake the importer, with the periodic pass as a fallback.
    """
    entry = dl_queue.get_item(str(qid or ""))
    if not entry or entry.get("status") not in _READY_STATUSES_FOR_AUTO or entry.get("move_interrupted"):
        return False
    if str(qid) in _PROCESSING:
        return True
    category = _normalise_dest_type(str(entry.get("category") or ""))
    if category == "music" or entry.get("book_auto_import"):
        return False
    if _AUTO_MOVE_SKIPPED.get(str(qid), ("", ""))[0] == _auto_move_signature(entry):
        return False
    if str(qid) in _AUTO_MOVE_CHECKING:
        return True
    try:
        completed = float(entry.get("completed_at") or 0)
    except (TypeError, ValueError):
        completed = 0
    return bool(completed) and time.time() - completed < _AUTO_MOVE_VERDICT_GRACE


def auto_move_review_reason(qid: str) -> str:
    """Why the auto-mover left this finished download for a person, if it did."""
    entry = dl_queue.get_item(str(qid or ""))
    if entry and entry.get("move_interrupted"):
        return entry.get("status_message") or "Move interrupted"
    saved = _AUTO_MOVE_SKIPPED.get(str(qid or ""))
    if not entry or not saved or saved[0] != _auto_move_signature(entry):
        return ""
    return saved[1]


async def _auto_move_left_for_review(qid: str, signature: str, reason: str) -> None:
    _AUTO_MOVE_SKIPPED[qid] = (signature, reason)
    await dl_queue.note_needs_review(qid, reason)
    # The item now really needs a person; refresh everyone's badges.
    activity_router.invalidate_alerts_cache()
    events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "ready", "reason": "needs_review"})


async def auto_move_once() -> int:
    moved = 0
    for item in dl_queue.all_items("ready"):
        qid = str(item.get("id") or "")
        entry = dl_queue.get_item(qid)
        if (not entry or entry.get("status") not in _READY_STATUSES_FOR_AUTO or entry.get("move_interrupted")
                or qid in _PROCESSING or qid in _AUTO_MOVE_CHECKING):
            continue
        category = _normalise_dest_type(str(entry.get("category") or ""))
        if category == "music" or entry.get("book_auto_import"):
            continue
        signature = _auto_move_signature(entry)
        if _AUTO_MOVE_SKIPPED.get(qid, ("", ""))[0] == signature:
            continue
        _AUTO_MOVE_CHECKING.add(qid)
        try:
            prep = await _prepare_payload(qid, mark_reviewed=False)
            body, reason = _auto_move_plan(entry, prep)
            review_reason = await _verify_anime_episode_numbers(entry, body) if body else reason
            if review_reason:
                await _auto_move_left_for_review(qid, signature, review_reason)
                logger.info("Auto-move left %s for review: %s", qid, review_reason)
                continue
            # A manual import may have finished while metadata was loading.
            current = dl_queue.get_item(qid)
            if not current or current.get("status") not in _READY_STATUSES_FOR_AUTO or qid in _PROCESSING:
                continue
            claims = {"sub": entry.get("requested_by") or "pimedia", "display_name": "Auto-move"}
            await dl_queue.mark_reviewed(qid)
            await _process_guarded(body, claims)
            moved += 1
            logger.info("Auto-moved %s: %s", qid, reason)
            activity_router.invalidate_alerts_cache()
        except Exception as exc:
            # Never retry-delete here: a failed auto-move just waits for a person.
            if not (dl_queue.get_item(qid) or {}).get("move_interrupted"):
                reason = str(exc.detail) if isinstance(exc, HTTPException) and exc.status_code == 409 else f"Auto-move failed: {exc}"
                await _auto_move_left_for_review(qid, signature, reason)
            logger.warning("Auto-move failed for %s: %s", qid, exc)
        finally:
            _AUTO_MOVE_CHECKING.discard(qid)
    return moved


async def auto_move_loop() -> None:
    while True:
        try:
            await auto_move_once()
        except Exception as exc:
            logger.warning("Auto-move loop error: %s", exc)
        await dl_queue.wait_for_import_ready(_AUTO_MOVE_INTERVAL)


@router.post("/queue/{qid}/audiobookshelf/scan")
async def retry_audiobookshelf_scan(qid: str, _: None = Depends(require_auth)):
    entry = dl_queue.get_item(qid)
    if not entry:
        raise HTTPException(status_code=404, detail="Queue item not found")
    if entry.get("category") != "audiobooks" and "Audiobooks" not in (entry.get("final_destination_path") or ""):
        raise HTTPException(status_code=409, detail="Queue item is not an audiobook move")
    if entry.get("status") not in ("moved", "completed", "done"):
        raise HTTPException(status_code=409, detail="Audiobook has not been moved yet")
    result = await audiobookshelf.scan_library()
    await dl_queue.record_audiobookshelf_scan(qid, result)
    return JSONResponse(result)
