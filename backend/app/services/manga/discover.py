"""Manga discovery rows for the Manga home page.

The scraper sources only know "recently updated", which is a poor way to find
something new to read. AniList has a free, keyless GraphQL API with trending,
popularity, scores, genres and per-title "people also read" lists, so the
discovery rows come from there. A row item is not readable by itself: the
frontend looks the title up on the enabled manga sources when it is opened.

Two requests per refresh: one looks up the library seeds (and the fixed
trending/popular/top rows), the second fetches genre rows picked from the
seeds' genres. Results are cached per library for a few hours.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from collections import Counter
from typing import Any

import httpx

from app.config import get_settings

log = logging.getLogger(__name__)

ANILIST_URL = "https://graphql.anilist.co"
_TIMEOUT_SECONDS = 9.0
_CACHE_TTL_SECONDS = 6 * 60 * 60
_CACHE_VERSION = 1
_MEMORY_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_SEED_LIMIT = 4
_ROW_SIZE = 18
_DEFAULT_GENRES = ["Action", "Romance", "Fantasy", "Comedy", "Drama", "Mystery"]
# AniList genres that make a useful row on their own.
_ROW_GENRES = {
    "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Mystery",
    "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller",
}

_MEDIA_FIELDS = """
  id
  title { english romaji native }
  synonyms
  coverImage { extraLarge large color }
  genres
  averageScore
  popularity
  chapters
  status
  format
  countryOfOrigin
  startDate { year }
  isAdult
"""


def _norm(value: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).split())


def _gql_string(value: str) -> str:
    return json.dumps(str(value or ""))


def _page(alias: str, args: str, size: int = _ROW_SIZE) -> str:
    return f"{alias}: Page(perPage: {size}) {{ media(type: MANGA, isAdult: false, {args}) {{ {_MEDIA_FIELDS} }} }}"


async def _query(query: str) -> dict[str, Any]:
    """One retry after a short pause: AniList sometimes drops or rate-limits a
    request sent right after another one."""
    try:
        return await _query_once(query)
    except Exception as exc:
        log.info("AniList query failed (%s: %s), retrying once", type(exc).__name__, exc)
        await asyncio.sleep(1.5)
        try:
            return await _query_once(query)
        except Exception as retry_exc:
            raise RuntimeError(f"{type(retry_exc).__name__}: {retry_exc}".rstrip(": ")) from retry_exc


async def _query_once(query: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=_TIMEOUT_SECONDS, trust_env=False) as client:
        resp = await client.post(
            ANILIST_URL,
            json={"query": query},
            headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": "PiMedia/1.0"},
        )
    payload = resp.json() if resp.content else {}
    if resp.status_code >= 400 and not payload.get("data"):
        message = "; ".join(str(err.get("message") or "") for err in payload.get("errors") or []) or f"HTTP {resp.status_code}"
        raise RuntimeError(f"AniList {message}")
    return payload.get("data") or {}


def _titles(media: dict[str, Any]) -> list[str]:
    title = media.get("title") or {}
    values = [title.get("english"), title.get("romaji"), *(media.get("synonyms") or [])]
    out: list[str] = []
    for value in values:
        value = str(value or "").strip()
        if value and value not in out:
            out.append(value)
    return out


def _item(media: dict[str, Any], reason: str) -> dict[str, Any] | None:
    if not media or media.get("isAdult"):
        return None
    titles = _titles(media)
    if not titles:
        return None
    cover = media.get("coverImage") or {}
    country = str(media.get("countryOfOrigin") or "")
    kind = {"KR": "Manhwa", "CN": "Manhua", "TW": "Manhua"}.get(country, "Manga")
    if media.get("format") == "NOVEL":
        kind = "Light novel"
    status = {
        "RELEASING": "Ongoing",
        "FINISHED": "Completed",
        "HIATUS": "Hiatus",
        "NOT_YET_RELEASED": "Upcoming",
        "CANCELLED": "Cancelled",
    }.get(str(media.get("status") or ""), "")
    return {
        "source": "anilist",
        "source_id": str(media.get("id") or ""),
        "anilist_id": media.get("id"),
        "title": titles[0],
        "aliases": titles[1:6],
        "cover_url": cover.get("extraLarge") or cover.get("large") or "",
        "cover_color": cover.get("color") or "",
        "genres": list(media.get("genres") or [])[:4],
        "tags": list(media.get("genres") or [])[:3],
        "score": int(media.get("averageScore") or 0),
        "chapters": int(media.get("chapters") or 0),
        "status": status,
        "kind": kind,
        "year": (media.get("startDate") or {}).get("year") or None,
        "reason": reason,
    }


def _library_names(library_items: list[dict[str, Any]]) -> set[str]:
    out: set[str] = set()
    for row in library_items:
        for value in [row.get("title") or "", *(row.get("aliases") or [])]:
            norm = _norm(value)
            if norm:
                out.add(norm)
    return out


def _in_library(item: dict[str, Any], owned: set[str]) -> bool:
    return any(_norm(name) in owned for name in [item.get("title"), *(item.get("aliases") or [])])


class _RowBuilder:
    """Builds rows that skip owned titles and avoid repeating the same cover in
    every row; a title shown in an earlier row is only reused to fill a short row."""

    def __init__(self, owned: set[str]):
        self.owned = owned
        self.shown: set[str] = set()
        self.sections: list[dict[str, Any]] = []

    def add(self, key: str, title: str, subtitle: str, media_rows: list[dict[str, Any]], reason: str, min_items: int = 6) -> None:
        fresh: list[dict[str, Any]] = []
        repeats: list[dict[str, Any]] = []
        seen: set[str] = set()
        for media in media_rows:
            item = _item(media, reason)
            if not item or item["source_id"] in seen or _in_library(item, self.owned):
                continue
            seen.add(item["source_id"])
            (repeats if item["source_id"] in self.shown else fresh).append(item)
        items = fresh[:_ROW_SIZE]
        if len(items) < 10:
            items += repeats[: 10 - len(items)]
        if len(items) < min_items:
            return
        self.shown.update(item["source_id"] for item in items)
        self.sections.append({"key": key, "title": title, "subtitle": subtitle, "items": items})


def _cache_path(key: str):
    digest = hashlib.sha256(key.encode("utf-8", errors="ignore")).hexdigest()
    return get_settings().app_user_data_dir / "manga" / "discover-cache-v1" / f"{digest}.json"


def _cache_get(key: str) -> dict[str, Any] | None:
    cached = _MEMORY_CACHE.get(key)
    if cached and time.time() - cached[0] < _CACHE_TTL_SECONDS:
        return cached[1]
    try:
        path = _cache_path(key)
        row = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        saved_at = float(row.get("saved_at") or 0)
        payload = row.get("payload")
        if isinstance(payload, dict) and payload.get("sections") and time.time() - saved_at < _CACHE_TTL_SECONDS:
            _MEMORY_CACHE[key] = (saved_at, payload)
            return payload
    except Exception:
        pass
    return None


def _cache_set(key: str, payload: dict[str, Any]) -> None:
    saved_at = time.time()
    _MEMORY_CACHE[key] = (saved_at, payload)
    if len(_MEMORY_CACHE) > 32:
        _MEMORY_CACHE.pop(min(_MEMORY_CACHE, key=lambda k: _MEMORY_CACHE[k][0]), None)
    try:
        path = _cache_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"saved_at": saved_at, "payload": payload}, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _seed_query(seeds: list[dict[str, Any]]) -> str:
    parts = [
        _page("trending", "sort: [TRENDING_DESC, POPULARITY_DESC]"),
        _page("popular", "sort: [POPULARITY_DESC]"),
        _page("top", "sort: [SCORE_DESC], popularity_greater: 15000"),
        _page("manhwa", "countryOfOrigin: \"KR\", sort: [TRENDING_DESC, POPULARITY_DESC]"),
        _page("ongoing", "status: RELEASING, sort: [POPULARITY_DESC]"),
        _page("finished", "status: FINISHED, sort: [SCORE_DESC], popularity_greater: 20000"),
    ]
    for index, seed in enumerate(seeds):
        parts.append(
            f"s{index}: Media(search: {_gql_string(seed.get('title'))}, type: MANGA) {{ id title {{ english romaji }} genres "
            f"recommendations(sort: [RATING_DESC], perPage: 20) {{ nodes {{ rating mediaRecommendation {{ {_MEDIA_FIELDS} }} }} }} }}"
        )
    return "query { " + " ".join(parts) + " }"


def _genre_query(genres: list[str]) -> str:
    return "query { " + " ".join(
        _page(f"g{index}", f"genre: {_gql_string(genre)}, sort: [TRENDING_DESC, POPULARITY_DESC]")
        for index, genre in enumerate(genres)
    ) + " }"


def _media_list(data: dict[str, Any], alias: str) -> list[dict[str, Any]]:
    return list(((data.get(alias) or {}).get("media")) or [])


async def discover(library_items: list[dict[str, Any]], refresh: bool = False, *, owner: str = "") -> dict[str, Any]:
    seeds = [row for row in library_items if str(row.get("title") or "").strip()][:_SEED_LIMIT]
    library_key = "|".join(sorted(_norm(row.get("title") or "") for row in library_items[:40]))
    seed_key = "|".join(_norm(row.get("title") or "") for row in seeds)
    cache_key = f"v{_CACHE_VERSION}:{owner}:{seed_key}:{library_key}"
    if not refresh:
        cached = _cache_get(cache_key)
        if cached:
            return cached

    owned = _library_names(library_items)
    errors: list[dict[str, str]] = []
    try:
        data = await _query(_seed_query(seeds))
    except Exception as exc:
        log.warning("AniList discover failed: %s", exc)
        return {"sections": [], "errors": [{"source": "anilist", "message": str(exc)}], "provider": "anilist"}

    builder = _RowBuilder(owned)
    genre_counts: Counter[str] = Counter()
    seed_rows: list[tuple[str, list[dict[str, Any]]]] = []
    for index, seed in enumerate(seeds):
        media = data.get(f"s{index}") or {}
        genre_counts.update(genre for genre in media.get("genres") or [] if genre in _ROW_GENRES)
        nodes = ((media.get("recommendations") or {}).get("nodes")) or []
        recs = [node.get("mediaRecommendation") for node in nodes if (node.get("rating") or 0) > 0 and node.get("mediaRecommendation")]
        if recs:
            seed_rows.append((str(seed.get("title") or ""), recs))

    # Personal rows first: what readers of your series also read.
    for title, recs in seed_rows[:3]:
        builder.add(f"because:{_norm(title)}", f"Because you read {title}", "Readers of this series also loved these.", recs, f"Like {title}", min_items=4)

    builder.add("trending", "Trending now", "What manga readers are picking up this week.", _media_list(data, "trending"), "Trending")

    picked = [genre for genre, _count in genre_counts.most_common(3)]
    for genre in _DEFAULT_GENRES:
        if len(picked) >= 3:
            break
        if genre not in picked:
            picked.append(genre)
    genre_data: dict[str, Any] = {}
    try:
        genre_data = await _query(_genre_query(picked))
    except Exception as exc:
        errors.append({"source": "anilist", "message": f"Genres: {exc}"})

    personal_genres = {genre for genre, _count in genre_counts.most_common(3)}
    builder.add("popular", "Most popular", "The series everyone has read.", _media_list(data, "popular"), "Popular")
    for index, genre in enumerate(picked):
        subtitle = "A genre you read a lot." if genre in personal_genres else f"Popular {genre.lower()} series right now."
        builder.add(f"genre:{_norm(genre)}", f"{genre} picks", subtitle, _media_list(genre_data, f"g{index}"), genre)
        if index == 0:
            builder.add("manhwa", "Popular manhwa", "Korean webtoons people are reading now.", _media_list(data, "manhwa"), "Manhwa")
    builder.add("top", "Top rated", "The highest scored series of all time.", _media_list(data, "top"), "Top rated")
    builder.add("ongoing", "Ongoing hits", "Still releasing, so new chapters keep coming.", _media_list(data, "ongoing"), "Ongoing")
    builder.add("finished", "Completed and worth a binge", "Finished series you can read start to end.", _media_list(data, "finished"), "Completed")

    payload = {
        "sections": builder.sections,
        "errors": errors,
        "provider": "anilist",
        "genres": picked,
        "generated_at": int(time.time()),
    }
    # A partial result (genre rows missing) is served but not cached, so the
    # next visit tries again instead of keeping it for hours.
    if builder.sections and not errors:
        _cache_set(cache_key, payload)
    return payload
