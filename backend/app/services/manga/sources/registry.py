from __future__ import annotations

import asyncio
import logging
import re
from difflib import SequenceMatcher
from typing import Any

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource
from app.services.manga.sources.asurascans import AsuraScansSource
from app.services.manga.sources.comick import ComickSource
from app.services.manga.sources.hivetoons import HiveToonsSource
from app.services.manga.sources.mangakatana import MangaKatanaSource
from app.services.manga.sources.mgeko import MgekoSource
from app.services.manga import store

logger = logging.getLogger("services.manga.registry")


SOURCES: dict[str, MangaSource] = {
    "mgeko": MgekoSource(),
    "asurascans": AsuraScansSource(),
    "mangakatana": MangaKatanaSource(),
    "comick": ComickSource(),
    "hivetoons": HiveToonsSource(),
}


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
    return url


def _names(row: dict[str, Any]) -> set[str]:
    values = {row.get("title") or ""}
    values.update(row.get("aliases") or [])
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
    priorities = {row["key"]: int(row.get("priority") or 999) for row in list_sources()}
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

    async def run(key: str) -> tuple[str, list[MangaSearchResult]]:
        try:
            return key, await asyncio.wait_for(SOURCES[key].search(query, per_source_limit), timeout=14.0)
        except asyncio.TimeoutError:
            logger.warning("manga search timed out source=%s query=%r", key, query)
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
    if cached and not refresh:
        return cached
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    series = await SOURCES[source].get_series(source_id)
    payload = series.asdict()
    store.upsert_series(payload)
    return payload


async def get_chapters(source: str, source_id: str, refresh: bool = False, limit: int = 200) -> dict[str, Any]:
    cached = store.get_chapters(source, source_id)
    if cached and not refresh:
        status = _chapter_status(cached)
        should_refresh_mgeko = source == "mgeko" and len(cached) < min(limit, 2000) and (status.get("has_gap") or len(cached) >= 500)
        if not should_refresh_mgeko:
            return {
                "chapters": cached,
                "source": source,
                "source_id": source_id,
                "cached": True,
                "chapter_status": status,
            }
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    chapters = await SOURCES[source].get_chapters(source_id, limit=limit)
    payload = [chapter.asdict() for chapter in chapters]
    store.replace_chapters(source, source_id, payload)
    return {
        "chapters": payload,
        "source": source,
        "source_id": source_id,
        "cached": False,
        "chapter_status": _chapter_status(payload),
    }


async def check_latest_for_mapping(source: str, source_id: str) -> dict[str, Any]:
    data = await get_chapters(source, source_id, refresh=True, limit=100)
    chapters = data.get("chapters") or []
    latest = chapters[0] if chapters else {}
    return {
        "source": source,
        "source_id": source_id,
        "latest_chapter": latest.get("chapter") or "",
        "latest_chapter_id": latest.get("source_id") or "",
        "latest_title": latest.get("title") or "",
        "published_at": latest.get("published_at") or "",
        "chapter_count": len(chapters),
    }


async def get_chapter_pages(source: str, chapter_id: str, data_saver: bool = True) -> dict[str, Any]:
    if source not in SOURCES:
        raise KeyError(f"Unknown manga source: {source}")
    return await SOURCES[source].get_chapter_pages(chapter_id, data_saver=data_saver)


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


async def recommendations(
    library_items: list[dict[str, Any]],
    limit: int = 16,
    query: str = "",
    source_keys: list[str] | None = None,
) -> dict[str, Any]:
    query = query.strip()
    if query:
        return await _query_recommendations(query, library_items, limit, source_keys=source_keys)

    errors: list[dict[str, str]] = []
    rows: list[dict[str, Any]] = []
    seen_library = _excluded_titles(library_items)

    async def add_rows(reason: str, source_key: str, source_rows: list[MangaSearchResult]) -> None:
        for row in source_rows:
            payload = row.asdict()
            if _is_excluded(payload, seen_library):
                continue
            payload["reason"] = reason
            store.upsert_series(payload)
            rows.append(payload)

    for key in enabled_source_keys(source_keys or ["mgeko", "hivetoons"]):
        try:
            popular_rows = await asyncio.wait_for(SOURCES[key].popular(limit=limit), timeout=14.0)
            await add_rows(f"Recently updated on {SOURCES[key].label}", key, popular_rows)
        except Exception as exc:
            errors.append({"source": key, "message": str(exc)})

    seed_titles = [item.get("title") or "" for item in library_items[:4] if item.get("title")]
    for title in seed_titles:
        words = [word for word in _norm(title).split() if len(word) > 4][:3]
        if not words:
            continue
        try:
            data = await search_all(" ".join(words), limit=6, source_keys=["mgeko", "hivetoons"])
            for row in data.get("results") or []:
                if _is_excluded(row, seen_library):
                    continue
                row = dict(row)
                row["reason"] = f"Similar to {title[:80]}"
                rows.append(row)
        except Exception as exc:
            errors.append({"source": "recommendations", "message": str(exc)})

    merged = _merge_results(rows, " ".join(seed_titles))
    merged.sort(
        key=lambda row: (
            1 if _cover_url(row) else 0,
            _chapter_value(row.get("latest_chapter")),
            int(row.get("chapter_count") or 0),
        ),
        reverse=True,
    )
    merged = merged[:limit]
    return {"items": merged, "errors": errors}
