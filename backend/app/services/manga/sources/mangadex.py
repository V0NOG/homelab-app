from __future__ import annotations

import logging
from typing import Any

import httpx

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource

logger = logging.getLogger("services.manga.mangadex")


def _pick_lang(values: dict[str, Any] | None, preferred: tuple[str, ...] = ("en", "ja-ro", "ko-ro", "zh-ro")) -> str:
    if not isinstance(values, dict) or not values:
        return ""
    for lang in preferred:
        if values.get(lang):
            return str(values[lang])
    for value in values.values():
        if value:
            return str(value)
    return ""


def _rel_names(item: dict[str, Any], rel_type: str) -> list[str]:
    names: list[str] = []
    for rel in item.get("relationships") or []:
        if rel.get("type") != rel_type:
            continue
        attrs = rel.get("attributes") or {}
        name = attrs.get("name") or attrs.get("username")
        if name and name not in names:
            names.append(str(name))
    return names


def _cover_file(item: dict[str, Any]) -> str:
    for rel in item.get("relationships") or []:
        if rel.get("type") != "cover_art":
            continue
        attrs = rel.get("attributes") or {}
        for key in ("fileName", "filename", "file_name"):
            if attrs.get(key):
                return str(attrs.get(key) or "")
    return ""


class MangaDexSource(MangaSource):
    key = "mangadex"
    label = "MangaDex"
    homepage = "https://mangadex.org"

    def __init__(self) -> None:
        self.base_url = "https://api.mangadex.org"

    def _headers(self) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "User-Agent": "PiMedia Manga Tracker/0.1 (+self-hosted)",
        }

    def _parse_manga(self, item: dict[str, Any]) -> MangaSearchResult:
        attrs = item.get("attributes") or {}
        source_id = str(item.get("id") or "")
        title = _pick_lang(attrs.get("title")) or source_id
        aliases: list[str] = []
        for row in attrs.get("altTitles") or []:
            text = _pick_lang(row, preferred=("en", "ja", "ja-ro", "ko", "ko-ro", "zh", "zh-ro"))
            if text and text != title and text not in aliases:
                aliases.append(text)
        cover = _cover_file(item)
        cover_url = f"https://uploads.mangadex.org/covers/{source_id}/{cover}.256.jpg" if cover else ""
        tags = []
        for tag in attrs.get("tags") or []:
            name = _pick_lang((tag.get("attributes") or {}).get("name"))
            if name:
                tags.append(name)
        return MangaSearchResult(
            source=self.key,
            source_id=source_id,
            title=title,
            url=f"https://mangadex.org/title/{source_id}",
            cover_url=cover_url,
            description=_pick_lang(attrs.get("description")),
            authors=_rel_names(item, "author"),
            artists=_rel_names(item, "artist"),
            status=str(attrs.get("status") or ""),
            latest_chapter=str(attrs.get("lastChapter") or ""),
            aliases=aliases,
            original_language=str(attrs.get("originalLanguage") or ""),
            content_rating=str(attrs.get("contentRating") or ""),
            tags=tags,
            year=attrs.get("year"),
            raw=item,
        )

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        params: list[tuple[str, Any]] = [
            ("title", query),
            ("limit", max(1, min(limit, 50))),
            ("order[relevance]", "desc"),
            ("includes[]", "cover_art"),
            ("includes[]", "author"),
            ("includes[]", "artist"),
            ("contentRating[]", "safe"),
            ("contentRating[]", "suggestive"),
            ("contentRating[]", "erotica"),
        ]
        async with httpx.AsyncClient(timeout=12.0, trust_env=False, headers=self._headers()) as client:
            res = await client.get(f"{self.base_url}/manga", params=params)
            res.raise_for_status()
            data = res.json()
        return [self._parse_manga(item) for item in data.get("data") or []]

    async def get_series(self, source_id: str) -> MangaSearchResult:
        params = [("includes[]", "cover_art"), ("includes[]", "author"), ("includes[]", "artist")]
        async with httpx.AsyncClient(timeout=12.0, trust_env=False, headers=self._headers()) as client:
            res = await client.get(f"{self.base_url}/manga/{source_id}", params=params)
            res.raise_for_status()
            data = res.json()
        return self._parse_manga(data.get("data") or {})

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        params: list[tuple[str, Any]] = [
            ("limit", max(1, min(limit, 500))),
            ("translatedLanguage[]", "en"),
            ("order[chapter]", "desc"),
            ("includes[]", "scanlation_group"),
        ]
        async with httpx.AsyncClient(timeout=15.0, trust_env=False, headers=self._headers()) as client:
            res = await client.get(f"{self.base_url}/manga/{source_id}/feed", params=params)
            res.raise_for_status()
            data = res.json()
        chapters: list[MangaChapter] = []
        for item in data.get("data") or []:
            attrs = item.get("attributes") or {}
            groups = _rel_names(item, "scanlation_group")
            chapters.append(MangaChapter(
                source=self.key,
                source_id=str(item.get("id") or ""),
                series_source_id=source_id,
                title=str(attrs.get("title") or ""),
                chapter=str(attrs.get("chapter") or ""),
                volume=str(attrs.get("volume") or ""),
                language=str(attrs.get("translatedLanguage") or ""),
                groups=groups,
                readable_at=f"https://mangadex.org/chapter/{item.get('id')}",
                external_url=str(attrs.get("externalUrl") or ""),
                published_at=str(attrs.get("publishAt") or attrs.get("createdAt") or ""),
                pages=int(attrs.get("pages") or 0),
            ))
        return chapters

    async def get_chapter_pages(self, chapter_id: str, data_saver: bool = True) -> dict:
        async with httpx.AsyncClient(timeout=12.0, trust_env=False, headers=self._headers()) as client:
            res = await client.get(f"{self.base_url}/at-home/server/{chapter_id}")
            res.raise_for_status()
            data = res.json()
        chapter = data.get("chapter") or {}
        files = chapter.get("dataSaver" if data_saver else "data") or []
        mode = "data-saver" if data_saver else "data"
        base = data.get("baseUrl") or ""
        hash_value = chapter.get("hash") or ""
        pages = [
            {
                "index": idx,
                "url": f"{base}/{mode}/{hash_value}/{filename}",
                "filename": filename,
            }
            for idx, filename in enumerate(files)
            if base and hash_value and filename
        ]
        return {
            "source": self.key,
            "chapter_id": chapter_id,
            "data_saver": data_saver,
            "base_url": base,
            "pages": pages,
            "cache_policy": "URLs are returned for reading; images are not stored by PiMedia.",
        }
