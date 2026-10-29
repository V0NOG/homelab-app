from __future__ import annotations

import asyncio
import base64
import logging
import re
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource

logger = logging.getLogger("services.manga.asurascans")

_BASE = "https://asurascans.com"
_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "User-Agent": "Mozilla/5.0 PiMedia Manga Tracker/0.1 (+self-hosted)",
}


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _absolute(url: str) -> str:
    return urljoin(_BASE, url or "")


def _meta(soup: BeautifulSoup, name: str) -> str:
    node = soup.find("meta", attrs={"name": name}) or soup.find("meta", attrs={"property": name})
    return _clean(node.get("content") if node else "")


def _series_slug(url_or_slug: str) -> str:
    value = str(url_or_slug or "").strip()
    path = urlparse(value).path if value.startswith("http") else value
    match = re.search(r"/comics/([^/?#]+)/?", path)
    return match.group(1) if match else value.strip("/")


def _valid_series_slug(value: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{2,}", value or ""))


def _chapter_number(value: str) -> str:
    match = re.search(r"/chapter/([0-9]+(?:\.[0-9]+)?)", value, re.I)
    if match:
        return match.group(1)
    match = re.search(r"chapter[-\s:]*(\d+(?:\.\d+)?)", value, re.I)
    return match.group(1) if match else ""


def _encode_path(path_or_url: str) -> str:
    path = urlparse(path_or_url).path if str(path_or_url).startswith("http") else str(path_or_url or "")
    return base64.urlsafe_b64encode(path.strip().encode("utf-8")).decode("ascii").rstrip("=")


def _decode_path(chapter_id: str) -> str:
    value = str(chapter_id or "").strip()
    padded = value + ("=" * (-len(value) % 4))
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
    except Exception:
        return value


async def _get_text(path: str) -> str:
    async with httpx.AsyncClient(timeout=18.0, follow_redirects=True, trust_env=False, headers=_HEADERS) as client:
        res = await client.get(_absolute(path))
        res.raise_for_status()
        return res.text


def _best_img(node) -> str:
    if not node:
        return ""
    img = node.select_one("img")
    if not img:
        return ""
    for attr in ("src", "data-src", "data-lazy-src", "data-original"):
        if img.get(attr):
            return _absolute(img.get(attr) or "")
    return ""


def _card_for_link(link):
    node = link
    for _ in range(6):
        node = node.parent
        if not node:
            break
        if node.select_one("img") and node.select_one('a[href*="/comics/"]'):
            return node
    return link.parent


def _parse_listing(html: str, limit: int) -> list[MangaSearchResult]:
    soup = BeautifulSoup(html, "html.parser")
    rows: list[MangaSearchResult] = []
    seen: set[str] = set()
    for link in soup.select('a[href*="/comics/"]'):
        slug = _series_slug(link.get("href") or "")
        if not _valid_series_slug(slug) or slug in seen:
            continue
        card = _card_for_link(link)
        img = card.select_one("img") if card else None
        title = _clean(img.get("alt") if img else "") or _clean(link.get_text(" ")) or slug.replace("-", " ").title()
        if not title or title.lower() in {"comics", "browse comics"}:
            continue
        seen.add(slug)
        text = _clean(card.get_text(" ")) if card else title
        chapters = re.findall(r"Chapter\s+([0-9]+(?:\.[0-9]+)?)", text, re.I)
        tags = ["AsuraScans"]
        for tag in re.findall(r"\b(manhwa|manga|manhua)\b", text, re.I):
            if tag.title() not in tags:
                tags.append(tag.title())
        rows.append(MangaSearchResult(
            source="asurascans",
            source_id=slug,
            title=title,
            url=f"{_BASE}/comics/{slug}",
            cover_url=_best_img(card),
            latest_chapter=chapters[0] if chapters else "",
            tags=tags[:6],
            raw={"listing_text": text[:500]},
        ))
        if len(rows) >= limit:
            break
    return rows


def _parse_series(source_id: str, html: str) -> MangaSearchResult:
    soup = BeautifulSoup(html, "html.parser")
    title = _meta(soup, "og:title") or _meta(soup, "twitter:title") or _meta(soup, "title") or source_id.replace("-", " ").title()
    title = re.sub(r"\s*\|\s*Asura\s*Scans\s*$", "", title, flags=re.I).strip() or title
    description = _meta(soup, "description") or _meta(soup, "og:description")
    cover = _meta(soup, "og:image") or _meta(soup, "twitter:image") or _best_img(soup)
    chapters = _parse_chapters(source_id, html, 1000)
    tags: list[str] = []
    for block in soup.find_all("script", attrs={"type": "application/ld+json"}):
        text = block.string or block.get_text(" ")
        for tag in re.findall(r'"genre"\s*:\s*\[(.*?)\]', text, re.S):
            for name in re.findall(r'"([^"]+)"', tag):
                if name and name not in tags:
                    tags.append(name)
    return MangaSearchResult(
        source="asurascans",
        source_id=source_id,
        title=title,
        url=f"{_BASE}/comics/{source_id}",
        cover_url=_absolute(cover),
        description=description,
        status=_clean(re.search(r'"status"\s*:\s*\[0,\s*"([^"]+)"\]', html).group(1)) if re.search(r'"status"\s*:\s*\[0,\s*"([^"]+)"\]', html) else "",
        latest_chapter=chapters[0].chapter if chapters else "",
        chapter_count=len(chapters),
        tags=tags[:20] or ["AsuraScans"],
    )


def _parse_chapters(source_id: str, html: str, limit: int) -> list[MangaChapter]:
    soup = BeautifulSoup(html, "html.parser")
    chapters: list[MangaChapter] = []
    seen: set[str] = set()
    for link in soup.select(f'a[href*="/comics/{source_id}/chapter/"]'):
        href = link.get("href") or ""
        path = urlparse(href).path if href.startswith("http") else href
        chapter = _chapter_number(path) or _chapter_number(_clean(link.get_text(" ")))
        if not path or not chapter or path in seen:
            continue
        seen.add(path)
        label = _clean(link.get_text(" "))
        title = re.sub(r"^Chapter\s+[0-9.]+\s*", "", label, flags=re.I).strip()
        chapters.append(MangaChapter(
            source="asurascans",
            source_id=_encode_path(path),
            series_source_id=source_id,
            title=title,
            chapter=chapter,
            language="en",
            groups=["AsuraScans"],
            readable_at=_absolute(path),
            pages=0,
        ))
        if len(chapters) >= limit:
            break
    chapters.sort(key=lambda c: (c.numeric_chapter(), c.source_id), reverse=True)
    return chapters


def _parse_pages(html: str) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    pages: list[dict[str, Any]] = []
    seen: set[str] = set()
    for img in soup.select('img[src*="asura-images/chapters/"]'):
        url = img.get("src") or ""
        if not url:
            continue
        absolute = _absolute(url)
        if absolute in seen:
            continue
        seen.add(absolute)
        pages.append({
            "index": len(pages),
            "url": absolute,
            "filename": absolute.split("?", 1)[0].rsplit("/", 1)[-1],
            "width": int(img.get("width") or 0) if str(img.get("width") or "").isdigit() else 0,
            "height": int(img.get("height") or 0) if str(img.get("height") or "").isdigit() else 0,
        })
    if pages:
        return pages
    for idx, url in enumerate(re.findall(r'https://cdn\.asurascans\.com/asura-images/chapters/[^"&<\s]+', html)):
        clean_url = url.replace("&amp;", "&")
        if clean_url in seen:
            continue
        seen.add(clean_url)
        pages.append({"index": idx, "url": clean_url, "filename": clean_url.split("?", 1)[0].rsplit("/", 1)[-1]})
    return pages


class AsuraScansSource(MangaSource):
    key = "asurascans"
    label = "AsuraScans"
    homepage = _BASE
    default_enabled = True

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text(f"/browse?search={quote_plus(query)}")
        rows = await asyncio.to_thread(_parse_listing, html, max(1, min(limit, 60)))
        q = query.lower()
        return [row for row in rows if q in row.title.lower()][:limit] or rows[:limit]

    async def get_series(self, source_id: str) -> MangaSearchResult:
        slug = _series_slug(source_id)
        html = await _get_text(f"/comics/{slug}")
        return await asyncio.to_thread(_parse_series, slug, html)

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        slug = _series_slug(source_id)
        html = await _get_text(f"/comics/{slug}")
        return await asyncio.to_thread(_parse_chapters, slug, html, max(1, min(limit, 2000)))

    async def popular(self, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text("/browse")
        return await asyncio.to_thread(_parse_listing, html, max(1, min(limit, 60)))

    async def get_chapter_pages(self, chapter_id: str, data_saver: bool = True) -> dict:
        path = _decode_path(chapter_id)
        html = await _get_text(path)
        pages = await asyncio.to_thread(_parse_pages, html)
        return {
            "source": self.key,
            "chapter_id": chapter_id,
            "data_saver": data_saver,
            "pages": pages,
            "cache_policy": "URLs are returned for reading; images are not stored by PiMedia.",
        }
