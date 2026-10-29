from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource

logger = logging.getLogger("services.manga.comick")


class ComickUnavailable(RuntimeError):
    pass


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _first_text(value: Any) -> str:
    if isinstance(value, str):
        return _clean(value)
    if isinstance(value, dict):
        for key in ("en", "english", "title", "name"):
            if value.get(key):
                return _clean(value[key])
        for candidate in value.values():
            text = _first_text(candidate)
            if text:
                return text
    if isinstance(value, list):
        for candidate in value:
            text = _first_text(candidate)
            if text:
                return text
    return ""


def _cover_url(item: dict[str, Any]) -> str:
    covers = item.get("md_covers") or item.get("covers") or []
    if isinstance(covers, list) and covers:
        first = covers[0] or {}
        filename = first.get("b2key") or first.get("filename") or first.get("fileName")
        if filename:
            return f"https://meo.comick.pictures/{filename}"
    url = item.get("cover_url") or item.get("coverUrl")
    return str(url or "")


def _aliases(item: dict[str, Any], title: str) -> list[str]:
    aliases: list[str] = []
    for key in ("alias", "aliases", "mu_comics", "md_titles"):
        value = item.get(key)
        rows = value if isinstance(value, list) else [value]
        for row in rows:
            text = _first_text(row)
            if text and text != title and text not in aliases:
                aliases.append(text)
    return aliases[:20]


def _parse_series(item: dict[str, Any]) -> MangaSearchResult:
    source_id = str(item.get("hid") or item.get("id") or item.get("slug") or "")
    slug = str(item.get("slug") or source_id)
    title = _first_text(item.get("title")) or _first_text(item.get("md_titles")) or slug
    authors: list[str] = []
    artists: list[str] = []
    for group in ("artists", "authors", "md_comic_md_artists", "md_comic_md_authors"):
        for row in item.get(group) or []:
            name = _first_text(row)
            if not name:
                continue
            target = artists if "artist" in group else authors
            if name not in target:
                target.append(name)
    tags = []
    for row in item.get("genres") or item.get("md_comic_md_genres") or []:
        text = _first_text(row)
        if text:
            tags.append(text)
    latest = item.get("last_chapter") or item.get("chapter_count") or ""
    return MangaSearchResult(
        source="comick",
        source_id=source_id,
        title=title,
        url=f"https://comick.io/comic/{slug}" if slug else "https://comick.io",
        cover_url=_cover_url(item),
        description=_first_text(item.get("desc") or item.get("description")),
        authors=authors,
        artists=artists,
        status=_clean(item.get("status") or item.get("bayesian_rating")),
        latest_chapter=str(latest or ""),
        chapter_count=int(item.get("chapter_count") or 0) if str(item.get("chapter_count") or "").isdigit() else 0,
        aliases=_aliases(item, title),
        original_language=_clean(item.get("country") or item.get("iso639_1")),
        content_rating=_clean(item.get("content_rating")),
        tags=tags[:20],
        year=item.get("year"),
        raw=item,
    )


def _comick_get(path: str, params: dict[str, Any] | None = None) -> Any:
    from curl_cffi import requests as cffi_requests

    url = f"https://api.comick.io{path}"
    headers = {
        "Accept": "application/json",
        "Referer": "https://comick.io/",
        "User-Agent": "Mozilla/5.0 PiMedia Manga Tracker",
    }
    res = cffi_requests.get(url, params=params or {}, headers=headers, impersonate="chrome124", timeout=18)
    if res.status_code in {403, 404, 429}:
        raise ComickUnavailable(f"Comick unavailable ({res.status_code})")
    res.raise_for_status()
    ctype = res.headers.get("content-type", "")
    if "json" not in ctype and not res.text.lstrip().startswith(("{", "[")):
        raise RuntimeError("Comick returned a non-JSON response")
    return res.json()


class ComickSource(MangaSource):
    key = "comick"
    label = "Comick"
    homepage = "https://comick.io"

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        try:
            data = await asyncio.to_thread(_comick_get, "/v1.0/search", {"q": query, "page": 1, "limit": max(1, min(limit, 50))})
        except ComickUnavailable as exc:
            logger.info("Comick search skipped query=%r: %s", query, exc)
            return []
        rows = data if isinstance(data, list) else data.get("data") or data.get("results") or []
        return [_parse_series(row) for row in rows if isinstance(row, dict)]

    async def get_series(self, source_id: str) -> MangaSearchResult:
        data = await asyncio.to_thread(_comick_get, f"/comic/{source_id}", {"tachiyomi": "true"})
        row = data.get("comic") if isinstance(data, dict) else data
        if not isinstance(row, dict):
            raise RuntimeError("Comick series response was empty")
        return _parse_series(row)

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        wanted = max(1, min(limit, 2000))
        per_page = min(wanted, 300)
        rows: list[Any] = []
        # Comick pages its chapter list; keep reading until a short page so
        # long series include chapter 1 instead of only the newest page.
        for page in range(1, 12):
            data = await asyncio.to_thread(_comick_get, f"/comic/{source_id}/chapters", {"lang": "en", "limit": per_page, "page": page})
            batch = data.get("chapters") if isinstance(data, dict) else data
            batch = [row for row in (batch or []) if isinstance(row, dict)]
            rows.extend(batch)
            if len(batch) < per_page or len(rows) >= wanted:
                break
        chapters: list[MangaChapter] = []
        for row in rows[:wanted]:
            if not isinstance(row, dict):
                continue
            hid = str(row.get("hid") or row.get("id") or "")
            chap = row.get("chap") or row.get("chapter") or row.get("chapter_number") or ""
            groups = []
            for group in row.get("md_chapters_groups") or row.get("groups") or []:
                text = _first_text(group.get("md_groups") if isinstance(group, dict) else group)
                if text:
                    groups.append(text)
            chapters.append(MangaChapter(
                source=self.key,
                source_id=hid,
                series_source_id=source_id,
                title=_clean(row.get("title")),
                chapter=str(chap or ""),
                volume=str(row.get("vol") or row.get("volume") or ""),
                language=_clean(row.get("lang") or row.get("language")),
                groups=groups,
                readable_at=f"https://comick.io/comic/{source_id}/{hid}-chapter-{chap}" if hid else "",
                external_url=str(row.get("external_url") or ""),
                published_at=str(row.get("created_at") or row.get("updated_at") or ""),
                pages=int(row.get("page_count") or row.get("pages") or 0),
            ))
        chapters.sort(key=lambda c: (c.numeric_chapter(), c.published_at), reverse=True)
        return chapters
