from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import re
import time
from difflib import SequenceMatcher
from typing import Any
from urllib.parse import urlparse

import httpx

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.image_hosts import is_mgeko_image_cdn
from app.services.manga.sources.base import MangaSource
from app.services.manga.sources.asurascans import AsuraScansSource
from app.services.manga.sources.comick import ComickSource
from app.services.manga.sources.hivetoons import HiveToonsSource
from app.services.manga.sources.mangakatana import MangaKatanaSource
from app.services.manga.sources.mgeko import MgekoSource
from app.services.manga import store
from app.config import get_settings

logger = logging.getLogger("services.manga.registry")


SOURCES: dict[str, MangaSource] = {
    "mgeko": MgekoSource(),
    "asurascans": AsuraScansSource(),
    "mangakatana": MangaKatanaSource(),
    "comick": ComickSource(),
    "hivetoons": HiveToonsSource(),
}
_RECOMMENDATION_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_RECOMMENDATION_CACHE_TTL_SECONDS = 10 * 60
_POPULAR_SOURCE_TIMEOUT_SECONDS = 3.5
_PAGE_HOST_FAILURES: dict[str, float] = {}
_PAGE_HOST_FAILURE_TTL_SECONDS = 5 * 60
# Per-source search budget. Must stay well under the frontend's 9s (seeds) and
# 14s (search) request timeouts, or one hung source aborts the whole search.
_SEARCH_SOURCE_TIMEOUT_SECONDS = 7.0
# A source that times out is skipped for a while so typing doesn't wait on it.
_SEARCH_SOURCE_FAILURES: dict[str, float] = {}
_SEARCH_SOURCE_FAILURE_TTL_SECONDS = 5 * 60


def _recommendation_cache_path(key: str):
    digest = hashlib.sha256(key.encode("utf-8", errors="ignore")).hexdigest()
    return get_settings().app_user_data_dir / "manga" / "recommendation-cache-v2" / f"{digest}.json"


def _recommendation_cache_get(key: str) -> dict[str, Any] | None:
    cached = _RECOMMENDATION_CACHE.get(key)
    if cached and time.time() - cached[0] < _RECOMMENDATION_CACHE_TTL_SECONDS and not _has_share_card_covers(cached[1]):
        return cached[1]
    try:
        path = _recommendation_cache_path(key)
        row = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        saved_at = float(row.get("saved_at") or 0)
        payload = row.get("payload")
        if (
            isinstance(payload, dict)
            and time.time() - saved_at < _RECOMMENDATION_CACHE_TTL_SECONDS
            and not _has_share_card_covers(payload)
        ):
            _RECOMMENDATION_CACHE[key] = (saved_at, payload)
            return payload
    except Exception:
        pass
    return None


def _recommendation_cache_set(key: str, payload: dict[str, Any]) -> None:
    saved_at = time.time()
    _RECOMMENDATION_CACHE[key] = (saved_at, payload)
    try:
        path = _recommendation_cache_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"saved_at": saved_at, "payload": payload}, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def list_sources() -> list[dict[str, Any]]:
    settings = store.get_source_settings()
    out = []
    for key, source in SOURCES.items():
        cfg = settings.get(key, {})
        out.append({
            "key": key,
            "label": source.label,
            "homepage": source.homepage,
            "enabled": bool(cfg.get("enabled", source.default_enabled)),
            "priority": int(cfg.get("priority", 50)),
        })
    return sorted(out, key=lambda row: (not row["enabled"], row["priority"], row["label"]))


def enabled_source_keys(explicit: list[str] | None = None) -> list[str]:
    configured = list_sources()
    allowed = {s.strip().lower() for s in explicit or [] if s.strip()}
    return [
        row["key"]
        for row in configured
        if row["key"] in SOURCES and row["enabled"] and (not allowed or row["key"] in allowed)
    ]


def _norm(value: str) -> str:
    text = re.sub(r"[^a-z0-9]+", " ", str(value or "").lower())
    return " ".join(text.split())


def _tokens(value: str) -> set[str]:
    return {part for part in _norm(value).split() if len(part) > 2}


def _meaningful_words(value: str, limit: int = 4) -> list[str]:
    stop = {
        "manga",
        "manhwa",
        "manhua",
        "chapter",
        "chapters",
        "season",
        "official",
        "english",
        "read",
        "online",
        "the",
        "and",
        "with",
        "from",
        "that",
        "this",
    }
    words: list[str] = []
    for word in _norm(value).split():
        if len(word) < 4 or word in stop or word in words:
            continue
        words.append(word)
        if len(words) >= limit:
            break
    return words


def _chapter_value(value: Any) -> float:
    try:
        return float(str(value or "").strip())
    except Exception:
        return -1.0


def _format_chapter_number(value: float | int) -> str:
    number = float(value)
    return str(int(number)) if number.is_integer() else f"{number:g}"


def _format_range(start: int, end: int) -> str:
    return str(start) if start == end else f"{start}-{end}"


def _source_priorities() -> dict[str, int]:
    return {row["key"]: int(row.get("priority") or 999) for row in list_sources()}


def _chapter_status(chapters: list[dict[str, Any]]) -> dict[str, Any]:
    numbers: list[float] = []
    for row in chapters:
        value = row.get("chapter_number")
        if value in (None, ""):
            value = row.get("chapter")
        number = _chapter_value(value)
        if number > 0:
            numbers.append(number)
    unique = sorted(set(numbers))
    if not unique:
        return {"count": len(chapters), "has_gap": False, "missing_ranges": []}

    missing_ranges: list[str] = []
    minimum = unique[0]
    maximum = unique[-1]
    if minimum >= 2:
        missing_ranges.append(_format_range(1, max(1, int(minimum) - 1)))

    covered_whole_chapters = {int(number) for number in unique}
    gap_start: int | None = None
    gap_end: int | None = None
    for chapter in range(max(1, int(minimum)), int(maximum) + 1):
        if chapter in covered_whole_chapters:
            if gap_start is not None and gap_end is not None:
                missing_ranges.append(_format_range(gap_start, gap_end))
            gap_start = None
            gap_end = None
            continue
        if gap_start is None:
            gap_start = chapter
        gap_end = chapter
    if gap_start is not None and gap_end is not None:
        missing_ranges.append(_format_range(gap_start, gap_end))

    return {
        "count": len(chapters),
        "min_chapter": _format_chapter_number(minimum),
        "max_chapter": _format_chapter_number(maximum),
        "has_gap": bool(missing_ranges),
        "missing_ranges": missing_ranges[:8],
    }


def _cover_url(row: dict[str, Any]) -> str:
    url = str(row.get("cover_url") or row.get("coverUrl") or "").strip()
    lowered = url.lower()
    if not url or "default-placeholder" in lowered or "/placeholder" in lowered:
        return ""
    # og:image share cards are wide banners with the title printed on them,
    # not covers. Older cached rows can still carry one.
    if "/og-image/" in lowered or "/api/og" in lowered:
        return ""
    return url


def _title_parts(value: str) -> list[str]:
    """"Reborn Rich – The Youngest Son of a Conglomerate" is listed as just
    "Reborn Rich" elsewhere, so each side of a subtitle separator counts too."""
    parts = [part for part in re.split(r"\s+[-–—:|]\s+|:\s+", str(value or "")) if part.strip()]
    return [part for part in parts if len(_tokens(part)) >= 2] if len(parts) > 1 else []


def _names(row: dict[str, Any]) -> set[str]:
    values = {row.get("title") or ""}
    values.update(row.get("aliases") or [])
    for value in list(values):
        values.update(_title_parts(value))
    return {_norm(value) for value in values if _norm(value)}


def _same_work(candidate: dict[str, Any], group: list[dict[str, Any]], query: str) -> bool:
    candidate_names = _names(candidate)
    query_tokens = _tokens(query)
    for row in group:
        row_names = _names(row)
        if candidate_names & row_names:
            return True
        for left in candidate_names:
            left_tokens = _tokens(left)
            for right in row_names:
                right_tokens = _tokens(right)
                if not left_tokens or not right_tokens:
                    continue
                if SequenceMatcher(None, left, right).ratio() >= 0.86:
                    return True
                shared = left_tokens & right_tokens
                union = left_tokens | right_tokens
                if query_tokens and query_tokens <= left_tokens and query_tokens <= right_tokens:
                    return True
                if len(shared) >= 3 and len(shared) / max(1, len(union)) >= 0.52:
                    return True
    return False


def _merge_group(rows: list[dict[str, Any]], priorities: dict[str, int]) -> dict[str, Any]:
    def score(row: dict[str, Any]) -> tuple[float, int, int]:
        return (
            _chapter_value(row.get("latest_chapter")),
            int(row.get("chapter_count") or 0),
            -int(priorities.get(row.get("source") or "", 999)),
        )

    primary = max(rows, key=score)
    merged = dict(primary)
    merged_cover = _cover_url(merged) or next((_cover_url(row) for row in rows if _cover_url(row)), "")
    merged["cover_url"] = merged_cover
    merged["coverUrl"] = merged_cover
    merged["available_sources"] = [
        {
            "source": row.get("source") or "",
            "source_id": row.get("source_id") or "",
            "title": row.get("title") or "",
            "cover_url": _cover_url(row),
            "latest_chapter": row.get("latest_chapter") or "",
            "chapter_count": row.get("chapter_count") or 0,
            "url": row.get("url") or "",
        }
        for row in sorted(rows, key=score, reverse=True)
    ]
    merged["source_count"] = len(rows)
    merged["source_titles"] = [row.get("title") or "" for row in rows if row.get("title")]
    for key in ("authors", "artists", "aliases", "tags"):
        seen: list[str] = []
        for row in rows:
            for value in row.get(key) or []:
                if value and value not in seen:
                    seen.append(value)
        merged[key] = seen[:30]
    descriptions = [row.get("description") or "" for row in rows]
    merged["description"] = max(descriptions, key=len, default="")
    merged["latest_chapter"] = str(max((_chapter_value(row.get("latest_chapter")) for row in rows), default=-1)).rstrip("0").rstrip(".")
    if merged["latest_chapter"] == "-1":
        merged["latest_chapter"] = ""
    merged["chapter_count"] = max((int(row.get("chapter_count") or 0) for row in rows), default=0)
    return merged


def _merge_results(rows: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
    priorities = _source_priorities()
    groups: list[list[dict[str, Any]]] = []
    for row in rows:
        for group in groups:
            if _same_work(row, group, query):
                group.append(row)
                break
        else:
            groups.append([row])
    merged = [_merge_group(group, priorities) for group in groups]
    merged.sort(key=lambda row: (_chapter_value(row.get("latest_chapter")), int(row.get("chapter_count") or 0)), reverse=True)
    return merged


async def search_all(query: str, limit: int = 20, source_keys: list[str] | None = None) -> dict[str, Any]:
    keys = enabled_source_keys(source_keys)
    per_source_limit = max(3, min(limit, 30))
    errors: list[dict[str, str]] = []
    now = time.time()

    async def run(key: str) -> tuple[str, list[MangaSearchResult]]:
        if now - _SEARCH_SOURCE_FAILURES.get(key, 0) < _SEARCH_SOURCE_FAILURE_TTL_SECONDS:
            errors.append({"source": key, "message": "Temporarily skipped after a timeout"})
            return key, []
        try:
            rows = await asyncio.wait_for(SOURCES[key].search(query, per_source_limit), timeout=_SEARCH_SOURCE_TIMEOUT_SECONDS)
            _SEARCH_SOURCE_FAILURES.pop(key, None)
            return key, rows
        except asyncio.TimeoutError:
            logger.warning("manga search timed out source=%s query=%r", key, query)
            _SEARCH_SOURCE_FAILURES[key] = time.time()
            errors.append({"source": key, "message": "Timed out"})
            return key, []
        except Exception as exc:
            logger.warning("manga search failed source=%s query=%r: %s", key, query, exc)
            errors.append({"source": key, "message": str(exc)})
            return key, []

    batches = await asyncio.gather(*(run(key) for key in keys))
    seen: set[str] = set()
    raw_results: list[dict[str, Any]] = []
    for _key, rows in batches:
        for row in rows:
            key = f"{row.source}:{row.source_id}"
            if key in seen:
                continue
            seen.add(key)
            payload = row.asdict()
            store.upsert_series(payload)
            raw_results.append(payload)
    results = _merge_results(raw_results, query)[:limit]
    return {"results": results, "errors": errors, "sources": keys, "query": query, "raw_count": len(raw_results)}


async def recommendation_seeds(query: str, limit: int = 8, source_keys: list[str] | None = None) -> dict[str, Any]:
    data = await search_all(query, limit=limit, source_keys=source_keys)
    items: list[dict[str, Any]] = []
    for row in data.get("results") or []:
        items.append({
            "id": row.get("id") or f"{row.get('source')}:{row.get('source_id')}",
            "source": row.get("source") or "",
            "source_id": row.get("source_id") or "",
            "title": row.get("title") or "",
            "label": row.get("title") or "",
            "cover_url": row.get("cover_url") or row.get("coverUrl") or "",
            "coverUrl": row.get("cover_url") or row.get("coverUrl") or "",
            "latest_chapter": row.get("latest_chapter") or "",
            "chapter_count": row.get("chapter_count") or 0,
            "status": row.get("status") or "",
            "tags": row.get("tags") or [],
            "description": row.get("description") or "",
        })
    return {"items": items[:limit], "errors": data.get("errors") or [], "query": query}


async def get_series(source: str, source_id: str, refresh: bool = False) -> dict[str, Any]:
    cached = store.get_series(source, source_id)
    # Search/popular rows are intentionally lightweight. Do not mistake one for
    # a fully hydrated detail result or its generic card title/empty synopsis
    # will leak into the details page indefinitely.
    cache_has_details = bool(cached and (
        cached.get("description")
        or cached.get("authors")
        or cached.get("artists")
        or cached.get("aliases")
        or cached.get("tags")
    ))
    # A cached share-card cover means the row predates the cover fix: refetch.
    cache_cover_ok = bool(cached) and (_cover_url(cached) or not cached.get("cover_url"))
    if cached and cache_has_details and cache_cover_ok and not refresh:
        return cached
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    series = await SOURCES[source].get_series(source_id)
    payload = series.asdict()
    store.upsert_series(payload)
    return payload


def _chapter_cache_is_stale(source: str, source_id: str, cached: list[dict[str, Any]], limit: int) -> bool:
    if not cached:
        return True
    status = _chapter_status(cached)
    series = store.get_series(source, source_id) or {}
    listed_latest = _chapter_value(series.get("latest_chapter"))
    cached_latest = _chapter_value(status.get("max_chapter"))
    listed_count = int(series.get("chapter_count") or 0)
    if listed_latest > 0 and cached_latest > 0 and listed_latest > cached_latest:
        return True
    if listed_count > len(cached):
        return True
    if limit > len(cached) and len(cached) in {100, 200, 300, 500, 1000}:
        return True
    if limit > len(cached) and status.get("has_gap") and len(cached) < min(limit, 2000):
        return True
    return False


async def get_chapters(source: str, source_id: str, refresh: bool = False, limit: int = 200) -> dict[str, Any]:
    cached = store.get_chapters(source, source_id)
    if cached and not refresh:
        status = _chapter_status(cached)
        if not _chapter_cache_is_stale(source, source_id, cached, limit):
            return {
                "chapters": cached,
                "source": source,
                "source_id": source_id,
                "cached": True,
                "chapter_status": status,
            }
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    try:
        chapters = await SOURCES[source].get_chapters(source_id, limit=limit)
    except Exception:
        # A slow or blocked source should not hide chapters we already know.
        if cached:
            return {
                "chapters": cached,
                "source": source,
                "source_id": source_id,
                "cached": True,
                "chapter_status": _chapter_status(cached),
            }
        raise
    payload = [chapter.asdict() for chapter in chapters]
    if not payload and cached:
        # An empty scrape (challenge page, layout change) must not wipe the
        # chapters already stored, including the one the reader just opened.
        return {
            "chapters": cached,
            "source": source,
            "source_id": source_id,
            "cached": True,
            "chapter_status": _chapter_status(cached),
        }
    store.replace_chapters(source, source_id, payload)
    return {
        "chapters": payload,
        "source": source,
        "source_id": source_id,
        "cached": False,
        "chapter_status": _chapter_status(payload),
    }


def _chapter_key(row: dict[str, Any]) -> str:
    number = _chapter_value(row.get("chapter_number") if row.get("chapter_number") not in (None, "") else row.get("chapter"))
    if number > 0:
        return f"number:{number:g}"
    title = _norm(row.get("title") or "")
    return f"title:{title}" if title else f"id:{row.get('source')}:{row.get('source_id')}"


def _merge_chapter_rows(
    grouped: list[tuple[dict[str, Any], list[dict[str, Any]]]],
    primary_source: str,
) -> list[dict[str, Any]]:
    priorities = _source_priorities()
    merged: dict[str, dict[str, Any]] = {}

    def score(row: dict[str, Any]) -> tuple[int, int, float, str]:
        return (
            1 if row.get("source") == primary_source else 0,
            -int(priorities.get(row.get("source") or "", 999)),
            _chapter_value(row.get("chapter_number") if row.get("chapter_number") not in (None, "") else row.get("chapter")),
            str(row.get("published_at") or ""),
        )

    for _series, chapters in grouped:
        for chapter in chapters:
            key = _chapter_key(chapter)
            current = merged.get(key)
            if current is None or score(chapter) > score(current):
                merged[key] = chapter

    rows = list(merged.values())
    rows.sort(
        key=lambda row: (
            _chapter_value(row.get("chapter_number") if row.get("chapter_number") not in (None, "") else row.get("chapter")),
            str(row.get("published_at") or ""),
        ),
        reverse=True,
    )
    return rows


async def _mapped_series_candidates(primary: dict[str, Any], refresh: bool) -> list[dict[str, Any]]:
    source = primary.get("source") or ""
    source_id = primary.get("source_id") or ""
    title = primary.get("title") or ""
    candidates: list[dict[str, Any]] = [primary]
    seen: set[tuple[str, str]] = {(source, source_id)}

    for mapping in store.get_source_mappings(source, source_id):
        mapped_source = mapping.get("source") or ""
        mapped_source_id = mapping.get("source_id") or ""
        if not mapped_source or not mapped_source_id or mapped_source not in SOURCES:
            continue
        key = (mapped_source, mapped_source_id)
        if key in seen:
            continue
        try:
            row = await get_series(mapped_source, mapped_source_id, refresh=refresh)
            if not _same_work(row, [primary], title or primary.get("title") or ""):
                logger.info(
                    "manga mapped series rejected canonical=%s:%s mapped=%s:%s title=%r",
                    source,
                    source_id,
                    mapped_source,
                    mapped_source_id,
                    row.get("title"),
                )
                continue
            candidates.append(row)
            seen.add(key)
        except Exception as exc:
            logger.info("manga mapped series skipped source=%s source_id=%s: %s", mapped_source, mapped_source_id, exc)

    if not title:
        return candidates

    search_keys = [
        key for key in enabled_source_keys()
        if key != source and key in SOURCES and not any(row.get("source") == key for row in candidates)
    ]

    # Other catalogues often only know the short title, so search that too.
    queries = [title, *_title_parts(title)[:1]]

    async def search_source(key: str) -> tuple[str, list[Any]]:
        if time.time() - _SEARCH_SOURCE_FAILURES.get(key, 0) < _SEARCH_SOURCE_FAILURE_TTL_SECONDS:
            return key, []
        try:
            rows: list[Any] = []
            for query in queries:
                found = await asyncio.wait_for(SOURCES[key].search(query, limit=4), timeout=_SEARCH_SOURCE_TIMEOUT_SECONDS)
                rows.extend(found)
                if any(_same_work(match.asdict(), [primary], title) for match in found):
                    break
            return key, rows
        except asyncio.TimeoutError:
            _SEARCH_SOURCE_FAILURES[key] = time.time()
            logger.info("manga merge search timed out source=%s title=%r", key, title)
            return key, []
        except Exception as exc:
            logger.info("manga merge search skipped source=%s title=%r: %s", key, title, exc)
            return key, []

    # Search every other source at once: one slow catalogue must not push the
    # merged chapter list past the reader's request timeout.
    for key, matches in await asyncio.gather(*(search_source(key) for key in search_keys)):
        for match in matches:
            payload = match.asdict()
            if not _same_work(payload, [primary], title):
                continue
            candidate_key = (payload.get("source") or "", payload.get("source_id") or "")
            if not candidate_key[0] or not candidate_key[1] or candidate_key in seen:
                continue
            store.upsert_series(payload)
            store.upsert_source_mapping(source, source_id, candidate_key[0], candidate_key[1], payload.get("title") or "", 0.72)
            candidates.append(payload)
            seen.add(candidate_key)
            break

    return candidates


async def equivalent_series_candidates(
    source: str,
    source_id: str,
    title: str = "",
    refresh: bool = False,
) -> list[dict[str, Any]]:
    try:
        primary = await get_series(source, source_id, refresh=refresh)
    except Exception:
        primary = {
            "source": source,
            "source_id": source_id,
            "id": f"{source}:{source_id}",
            "title": title,
        }
    if title and not primary.get("title"):
        primary["title"] = title
    return await _mapped_series_candidates(primary, refresh=refresh)


async def series_sources(source: str, source_id: str, title: str = "", refresh: bool = False) -> list[dict[str, Any]]:
    """Every source that carries this series, with its chapter count, for the source picker."""
    candidates = await equivalent_series_candidates(source, source_id, title=title, refresh=refresh)

    async def describe(candidate: dict[str, Any]) -> dict[str, Any] | None:
        key = str(candidate.get("source") or "")
        sid = str(candidate.get("source_id") or "")
        if key not in SOURCES or not sid:
            return None
        try:
            data = await asyncio.wait_for(get_chapters(key, sid, limit=2000), timeout=15.0)
            chapters = data.get("chapters") or []
        except Exception as exc:
            logger.info("manga source picker skipped source=%s source_id=%s: %s", key, sid, exc)
            chapters = []
        # Entries with no chapters are dead duplicates, except the one being read.
        if not chapters and (key, sid) != (source, source_id):
            return None
        return {
            "source": key,
            "source_id": sid,
            "label": SOURCES[key].label,
            "title": candidate.get("title") or title,
            "chapter_count": len(chapters),
            "latest_chapter": chapters[0].get("chapter") if chapters else "",
            "current": (key, sid) == (source, source_id),
        }

    rows = [row for row in await asyncio.gather(*(describe(c) for c in candidates)) if row]
    seen: set[tuple[str, str]] = set()
    out: list[dict[str, Any]] = []
    for row in rows:
        k = (row["source"], row["source_id"])
        if k in seen:
            continue
        seen.add(k)
        out.append(row)
    return out


async def get_series_with_chapters(source: str, source_id: str, refresh: bool = False, limit: int = 2000) -> dict[str, Any]:
    primary = await get_series(source, source_id, refresh=refresh)
    candidates = await _mapped_series_candidates(primary, refresh=refresh)

    async def load(candidate: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]:
        data = await get_chapters(candidate.get("source") or "", candidate.get("source_id") or "", refresh=refresh, limit=limit)
        return candidate, data.get("chapters") or [], data.get("chapter_status") or {}

    async def safe_load(candidate: dict[str, Any]):
        try:
            return await load(candidate)
        except Exception as exc:
            logger.info(
                "manga candidate chapters skipped source=%s source_id=%s: %s",
                candidate.get("source"),
                candidate.get("source_id"),
                exc,
            )
            return None

    loaded: list[tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]] = [
        row for row in await asyncio.gather(*(safe_load(candidate) for candidate in candidates)) if row
    ]

    grouped = [(series, chapters) for series, chapters, _status in loaded if chapters]
    chapters = _merge_chapter_rows(grouped, primary.get("source") or source)[:limit] if grouped else []
    merged = _merge_group(candidates, _source_priorities()) if candidates else dict(primary)
    merged.update({
        "source": primary.get("source") or source,
        "source_id": primary.get("source_id") or source_id,
        "id": f"{primary.get('source') or source}:{primary.get('source_id') or source_id}",
        "title": primary.get("title") or merged.get("title") or "",
        "chapters": chapters,
        "chapter_status": {
            **_chapter_status(chapters),
            "merged_sources": [
                {
                    "source": series.get("source") or "",
                    "source_id": series.get("source_id") or "",
                    "title": series.get("title") or "",
                    "chapter_count": len(chapter_rows),
                    "latest_chapter": chapter_rows[0].get("chapter") if chapter_rows else "",
                }
                for series, chapter_rows, _status in loaded
            ],
        },
    })
    merged["available_sources"] = _merge_group(candidates, _source_priorities()).get("available_sources") or []
    return merged


async def check_latest_for_mapping(source: str, source_id: str) -> dict[str, Any]:
    data = await get_chapters(source, source_id, refresh=True, limit=2000)
    chapters = data.get("chapters") or []
    latest = chapters[0] if chapters else {}
    if source == "hivetoons":
        latest = {}
        for chapter in chapters[:8]:
            try:
                pages = await get_chapter_pages(source, chapter.get("source_id") or "", data_saver=True)
            except Exception:
                pages = {}
            if pages.get("pages"):
                latest = chapter
                break
    return {
        "source": source,
        "source_id": source_id,
        "latest_chapter": latest.get("chapter") or "",
        "latest_chapter_id": latest.get("source_id") or "",
        "latest_title": latest.get("title") or "",
        "published_at": latest.get("published_at") or "",
        "chapter_count": len(chapters),
    }


def _page_url(page: dict[str, Any]) -> str:
    return str(page.get("url") or page.get("src") or page.get("image_url") or "").strip()


def _page_headers(url: str) -> dict[str, str]:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    referer = f"{parsed.scheme}://{parsed.netloc}/"
    if is_mgeko_image_cdn(host) or host.endswith(".mgeko.cc"):
        referer = "https://www.mgeko.cc/"
    elif host.endswith(".mangakatana.com") or host == "mangakatana.com":
        referer = "https://mangakatana.com/"
    elif host.endswith(".asurascans.com") or host == "asurascans.com":
        referer = "https://asurascans.com/"
    elif host.endswith(".hivetoons.org") or host == "hivetoons.org":
        referer = "https://hivetoons.org/"
    return {
        "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        "Referer": referer,
        "User-Agent": "Mozilla/5.0 PiMedia Manga Reader/1.0 (+self-hosted)",
    }


def _looks_like_image(url: str, content_type: str, first_bytes: bytes) -> bool:
    kind = (content_type or "").split(";", 1)[0].strip().lower()
    if kind.startswith("image/"):
        return True
    extension = urlparse(url).path.rsplit(".", 1)[-1].lower() if "." in urlparse(url).path else ""
    if kind in {"", "application/octet-stream", "binary/octet-stream"} and extension in {
        "avif", "gif", "jpeg", "jpg", "png", "webp",
    }:
        return True
    return first_bytes.startswith((b"\xff\xd8\xff", b"\x89PNG", b"GIF8", b"RIFF"))


async def _page_image_available(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"http", "https"} or not host:
        return False
    failed_at = _PAGE_HOST_FAILURES.get(host)
    if failed_at and time.monotonic() - failed_at < _PAGE_HOST_FAILURE_TTL_SECONDS:
        return False
    try:
        timeout = httpx.Timeout(5.0, connect=4.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True, trust_env=False) as client:
            async with client.stream("GET", url, headers=_page_headers(url)) as response:
                response.raise_for_status()
                first_bytes = b""
                async for chunk in response.aiter_bytes():
                    first_bytes = chunk[:16]
                    break
                if _looks_like_image(url, response.headers.get("content-type", ""), first_bytes):
                    _PAGE_HOST_FAILURES.pop(host, None)
                    return True
    except Exception as exc:
        logger.info("manga page host unavailable host=%s: %s", host, exc)
    _PAGE_HOST_FAILURES[host] = time.monotonic()
    return False


def _same_chapter(candidate: dict[str, Any], requested: dict[str, Any]) -> bool:
    left = _chapter_value(candidate.get("chapter_number") if candidate.get("chapter_number") not in (None, "") else candidate.get("chapter"))
    right = _chapter_value(requested.get("chapter_number") if requested.get("chapter_number") not in (None, "") else requested.get("chapter"))
    if left >= 0 and right >= 0:
        return abs(left - right) < 0.0001
    return _chapter_key(candidate) == _chapter_key(requested)


async def _fallback_chapter_pages(
    source: str,
    chapter_id: str,
    data_saver: bool,
) -> dict[str, Any] | None:
    requested = store.get_chapter(source, chapter_id)
    if not requested:
        return None
    series_id = str(requested.get("series_source_id") or "")
    for mapping in store.get_related_source_mappings(source, series_id):
        candidate_source = str(mapping.get("source") or "")
        candidate_series_id = str(mapping.get("source_id") or "")
        if candidate_source not in SOURCES or candidate_source == source:
            continue
        try:
            chapter_data = await get_chapters(candidate_source, candidate_series_id, limit=2000)
            matching = next(
                (row for row in chapter_data.get("chapters") or [] if _same_chapter(row, requested)),
                None,
            )
            if not matching:
                continue
            payload = await SOURCES[candidate_source].get_chapter_pages(
                str(matching.get("source_id") or ""),
                data_saver=data_saver,
            )
            pages = payload.get("pages") or []
            first_url = _page_url(pages[0]) if pages else ""
            if not first_url or not await _page_image_available(first_url):
                continue
            return {
                **payload,
                "requested_source": source,
                "requested_chapter_id": chapter_id,
                "fallback": True,
                "fallback_source": candidate_source,
                "fallback_chapter_id": matching.get("source_id") or "",
                "fallback_reason": "The original image provider is unavailable.",
            }
        except Exception as exc:
            logger.info(
                "manga page fallback skipped requested=%s:%s candidate=%s:%s: %s",
                source,
                chapter_id,
                candidate_source,
                candidate_series_id,
                exc,
            )
    return None


async def get_chapter_pages(source: str, chapter_id: str, data_saver: bool = True) -> dict[str, Any]:
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    primary_error: Exception | None = None
    primary: dict[str, Any] = {}
    try:
        primary = await SOURCES[source].get_chapter_pages(chapter_id, data_saver=data_saver)
        pages = primary.get("pages") or []
        first_url = _page_url(pages[0]) if pages else ""
        if first_url and await _page_image_available(first_url):
            return primary
    except Exception as exc:
        primary_error = exc
        logger.info("manga primary chapter pages failed source=%s chapter=%s: %s", source, chapter_id, exc)

    fallback = await _fallback_chapter_pages(source, chapter_id, data_saver)
    if fallback:
        return fallback
    if primary_error:
        raise primary_error
    return {
        **primary,
        "image_warning": "The chapter image provider is currently unavailable and no alternate source was found.",
    }


def _excluded_titles(*groups: list[dict[str, Any]]) -> set[str]:
    out: set[str] = set()
    for rows in groups:
        for row in rows:
            for value in [row.get("title") or "", *(row.get("aliases") or [])]:
                norm = _norm(value)
                if norm:
                    out.add(norm)
    return out


def _is_excluded(row: dict[str, Any], excluded: set[str]) -> bool:
    names = _names(row)
    return bool(names & excluded)


def _recommendation_queries(seed: dict[str, Any], original_query: str) -> list[tuple[str, str]]:
    queries: list[tuple[str, str]] = []
    tags = [tag for tag in seed.get("tags") or [] if _meaningful_words(tag, 1)]
    if tags:
        queries.append(("Similar tags", " ".join(tags[:3])))
        for tag in tags[:2]:
            queries.append((f"Shares {tag}", tag))

    for alias in [seed.get("title") or "", *(seed.get("aliases") or [])]:
        words = _meaningful_words(alias, 3)
        if len(words) >= 2:
            queries.append((f"Similar to {seed.get('title') or original_query}", " ".join(words)))

    query_words = _meaningful_words(original_query, 3)
    if len(query_words) >= 2:
        queries.append((f"Related to {original_query[:80]}", " ".join(query_words)))

    seen: set[str] = set()
    out: list[tuple[str, str]] = []
    for reason, query in queries:
        norm = _norm(query)
        if not norm or norm in seen:
            continue
        seen.add(norm)
        out.append((reason, query))
    return out[:5]


async def _query_recommendations(
    query: str,
    library_items: list[dict[str, Any]],
    limit: int,
    source_keys: list[str] | None = None,
) -> dict[str, Any]:
    errors: list[dict[str, str]] = []
    rows: list[dict[str, Any]] = []
    seed_payloads: list[dict[str, Any]] = []
    seed_data = await search_all(query, limit=8, source_keys=source_keys)
    errors.extend(seed_data.get("errors") or [])
    seed_payloads = list(seed_data.get("results") or [])
    excluded = _excluded_titles(library_items, seed_payloads)
    exact_query = _norm(query)
    if exact_query:
        excluded.add(exact_query)

    async def collect(reason: str, q: str) -> None:
        try:
            data = await search_all(q, limit=max(6, min(limit, 12)), source_keys=source_keys)
            errors.extend(data.get("errors") or [])
            for row in data.get("results") or []:
                if _is_excluded(row, excluded):
                    continue
                payload = dict(row)
                payload["reason"] = reason
                rows.append(payload)
        except Exception as exc:
            errors.append({"source": "recommendations", "message": str(exc)})

    for seed in seed_payloads[:3]:
        for reason, q in _recommendation_queries(seed, query):
            await collect(reason, q)

    if not rows:
        for row in seed_payloads:
            if _is_excluded(row, _excluded_titles(library_items)):
                continue
            payload = dict(row)
            payload["reason"] = f"Matched {query[:80]}"
            rows.append(payload)

    merged = _merge_results(rows, query)
    merged.sort(
        key=lambda row: (
            1 if _cover_url(row) else 0,
            _chapter_value(row.get("latest_chapter")),
            int(row.get("chapter_count") or 0),
        ),
        reverse=True,
    )
    return {
        "items": merged[:limit],
        "errors": errors,
        "query": query,
        "seeds": seed_payloads[:3],
    }


def _has_share_card_covers(payload: dict[str, Any]) -> bool:
    """True when a cached payload still carries a share card, or was already
    blanked by an older clean_covers, so it must be rebuilt, not served."""
    rows = [row for row in payload.get("items") or [] if isinstance(row, dict)]
    for section in payload.get("sections") or []:
        if isinstance(section, dict):
            rows.extend(row for row in section.get("items") or [] if isinstance(row, dict))
    if not rows:
        return False
    if any(row.get("cover_url") and not _cover_url(row) for row in rows):
        return True
    return sum(1 for row in rows if not _cover_url(row)) * 2 > len(rows)


def clean_covers(payload: dict[str, Any]) -> dict[str, Any]:
    """Drop share-card covers from rows, including ones read from caches.
    Works on a copy so the in-memory recommendation cache is never blanked."""
    payload = copy.deepcopy(payload)
    _clean_covers_in_place(payload)
    return payload


def _clean_covers_in_place(payload: dict[str, Any]) -> None:
    for row in payload.get("items") or []:
        if isinstance(row, dict) and row.get("cover_url") and not _cover_url(row):
            row["cover_url"] = ""
            row["coverUrl"] = ""
    for section in payload.get("sections") or []:
        _clean_covers_in_place(section if isinstance(section, dict) else {})


async def recommendations(
    library_items: list[dict[str, Any]],
    limit: int = 16,
    query: str = "",
    source_keys: list[str] | None = None,
) -> dict[str, Any]:
    query = query.strip()
    if query:
        return await _query_recommendations(query, library_items, limit, source_keys=source_keys)

    keys = enabled_source_keys(source_keys or ["mgeko", "hivetoons"])
    library_key = "|".join(sorted(_norm(item.get("title") or "") for item in library_items[:12]))
    cache_key = f"{limit}:{','.join(keys)}:{library_key}"
    cached = _recommendation_cache_get(cache_key)
    if cached:
        return cached

    errors: list[dict[str, str]] = []
    rows: list[dict[str, Any]] = []
    seen_library = _excluded_titles(library_items)

    async def add_rows(reason: str, source_key: str, source_rows: list[MangaSearchResult]) -> None:
        for row in source_rows:
            payload = row.asdict()
            if _is_excluded(payload, seen_library):
                continue
            payload["cover_url"] = _cover_url(payload)
            payload["reason"] = reason
            store.upsert_series(payload)
            rows.append(payload)

    async def popular(key: str) -> tuple[str, list[MangaSearchResult] | None, Exception | None]:
        try:
            result = await asyncio.wait_for(
                SOURCES[key].popular(limit=limit),
                timeout=_POPULAR_SOURCE_TIMEOUT_SECONDS,
            )
            return key, result, None
        except Exception as exc:
            return key, None, exc

    for key, popular_rows, error in await asyncio.gather(*(popular(key) for key in keys)):
        if error is not None:
            errors.append({"source": key, "message": str(error)})
            continue
        await add_rows(f"Recently updated on {SOURCES[key].label}", key, popular_rows or [])

    merged = _merge_results(rows, library_key)
    merged.sort(
        key=lambda row: (
            1 if _cover_url(row) else 0,
            _chapter_value(row.get("latest_chapter")),
            int(row.get("chapter_count") or 0),
        ),
        reverse=True,
    )
    merged = merged[:limit]
    payload = {"items": merged, "errors": errors}
    if merged:
        _recommendation_cache_set(cache_key, payload)
        if len(_RECOMMENDATION_CACHE) > 64:
            oldest = min(_RECOMMENDATION_CACHE, key=lambda key: _RECOMMENDATION_CACHE[key][0])
            _RECOMMENDATION_CACHE.pop(oldest, None)
    return payload
