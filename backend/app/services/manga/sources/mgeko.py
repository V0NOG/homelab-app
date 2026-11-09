from __future__ import annotations

import asyncio
import logging
import re
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource

logger = logging.getLogger("services.manga.mgeko")

_BASE = "https://www.mgeko.cc"
_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "User-Agent": "Mozilla/5.0 PiMedia Manga Tracker/0.1 (+self-hosted)",
}
_GENERIC_CARD_TITLES = {"manga pinned", "pinned manga", "manga", "pinned", "cover", "read manga"}


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _absolute(url: str) -> str:
    if not url:
        return ""
    return urljoin(_BASE, url)


def _cover_or_empty(url: str) -> str:
    absolute = _absolute(url)
    lowered = absolute.lower()
    if "default-placeholder" in lowered or "/placeholder" in lowered:
        return ""
    return absolute


def _series_slug(url_or_slug: str) -> str:
    value = str(url_or_slug or "").strip()
    if not value:
        return ""
    if value.startswith("http"):
        path = urlparse(value).path
    else:
        path = value
    match = re.search(r"/manga/([^/]+)/?", path)
    return match.group(1) if match else value.strip("/")


def _chapter_slug(url_or_slug: str) -> str:
    value = str(url_or_slug or "").strip()
    if not value:
        return ""
    if value.startswith("http"):
        path = urlparse(value).path
    else:
        path = value
    match = re.search(r"/reader/(?:[^/]+/)?([^/]+)/?", path)
    return match.group(1) if match else value.strip("/")


def _chapter_number(value: str) -> str:
    match = re.search(r"chapter-([0-9]+(?:\.[0-9]+)?)", value, re.I)
    return match.group(1) if match else ""


def _valid_series_slug(value: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{2,}", value or ""))


async def _get_text(path: str) -> str:
    async with httpx.AsyncClient(timeout=18.0, follow_redirects=True, trust_env=False, headers=_HEADERS) as client:
        res = await client.get(_absolute(path))
        res.raise_for_status()
        return res.text


def _meta(soup: BeautifulSoup, name: str) -> str:
    node = soup.find("meta", attrs={"name": name}) or soup.find("meta", attrs={"property": name})
    return _clean(node.get("content") if node else "")


def _description(soup: BeautifulSoup) -> str:
    meta = _meta(soup, "description") or _meta(soup, "og:description")
    candidates = [meta]
    selectors = [
        '[itemprop="description"]',
        '.manga-description',
        '.novel-description',
        '.novel-summary',
        '.summary',
        '.description',
        '.post-content',
        '#description',
        '#synopsis',
    ]
    for selector in selectors:
        node = soup.select_one(selector)
        if not node:
            continue
        text = _clean(node.get_text(" "))
        if text:
            text = re.sub(r"^(Description|Summary|Synopsis)\s*:?\s*", "", text, flags=re.I).strip()
            candidates.append(text)
    meaningful = [
        text for text in candidates
        if text and len(text) > 24 and not re.search(r"read\s+.+\s+online", text, re.I)
    ]
    return max(meaningful or [text for text in candidates if text], key=len, default="")


def _listing_title(row, link, source_id: str) -> str:
    """Prefer visible work metadata over MGeko's generic pinned-card label."""
    image = row.select_one("img")
    title_node = row.select_one(".novel-title a, .novel-title, h2 a, h3 a, h4 a, .title a, .title")
    candidates = [
        _clean(title_node.get_text(" ")) if title_node else "",
        _clean(link.get_text(" ")),
        _clean(image.get("alt")) if image else "",
        _clean(link.get("title")),
    ]
    for candidate in candidates:
        if candidate and candidate.casefold() not in _GENERIC_CARD_TITLES:
            return candidate
    return source_id.replace("-", " ").title()


def _search_row(row) -> MangaSearchResult | None:
    link = row.select_one('a[href*="/manga/"]')
    if not link:
        return None
    source_id = _series_slug(link.get("href") or "")
    if not _valid_series_slug(source_id):
        return None
    title = _listing_title(row, link, source_id)
    img = row.select_one("img")
    cover = ""
    if img:
        # Listing pages lazy-load covers: src holds a default-placeholder
        # image and the real cover sits in data-src, so keep looking past
        # attributes that only resolve to a placeholder.
        for attr in ("data-src", "data-lazy-src", "data-original", "src"):
            if img.get(attr):
                cover = _cover_or_empty(img.get(attr) or "")
                if cover:
                    break
        if not cover:
            srcset = img.get("srcset") or img.get("data-srcset") or ""
            if srcset:
                cover = _cover_or_empty(srcset.split(",", 1)[0].strip().split(" ", 1)[0])
    stats = _clean(row.select_one(".novel-stats").get_text(" ")) if row.select_one(".novel-stats") else ""
    latest = ""
    match = re.search(r"Ch\.?\s*([0-9]+(?:\.[0-9]+)?)", stats, re.I)
    if match:
        latest = match.group(1)
    return MangaSearchResult(
        source="mgeko",
        source_id=source_id,
        title=title,
        url=f"{_BASE}/manga/{source_id}/",
        cover_url=cover,
        latest_chapter=latest,
        raw={"stats": stats},
    )


def _parse_series(source_id: str, html: str) -> MangaSearchResult:
    soup = BeautifulSoup(html, "html.parser")
    title = _meta(soup, "title").replace("[ALL CHAPTERS]", "").strip()
    if title.casefold() in _GENERIC_CARD_TITLES:
        title = ""
    if not title:
        og_title = _meta(soup, "og:title")
        title = re.sub(r"^\[Manga\]:?\s*Manga\s*|\s*Read$", "", og_title).strip()
    if not title or title.casefold() in _GENERIC_CARD_TITLES:
        heading = soup.select_one("h1, .novel-title, .manga-title")
        title = _clean(heading.get_text(" ")) if heading else ""
    title = title or source_id.replace("-", " ").title()
    description = _description(soup)
    cover = _meta(soup, "og:image") or _meta(soup, "image")
    authors: list[str] = []
    author_node = soup.select_one('[itemprop="author"]')
    if author_node:
        authors.append(_clean(author_node.get_text(" ")))
    tags = []
    for link in soup.select('a[href*="genre_included"]'):
        tag = _clean(link.get_text(" ")).replace(" Genre", "").strip()
        if tag and tag not in tags:
            tags.append(tag)
    chapter_links = soup.select('a[href*="/reader/"]')
    numbers = [_chapter_number(link.get("href") or "") for link in chapter_links]
    numeric = []
    for number in numbers:
        try:
            numeric.append(float(number))
        except Exception:
            pass
    latest = str(max(numeric)).rstrip("0").rstrip(".") if numeric else ""
    return MangaSearchResult(
        source="mgeko",
        source_id=source_id,
        title=title,
        url=f"{_BASE}/manga/{source_id}/",
        cover_url=_cover_or_empty(cover),
        description=description,
        authors=[a for a in authors if a],
        status="",
        latest_chapter=latest,
        chapter_count=len({_chapter_slug(link.get("href") or "") for link in chapter_links}),
        tags=tags[:20],
        raw={},
    )


async def _get_all_chapters_html(source_id: str) -> str:
    pages: list[str] = []
    try:
        html = await _get_text(f"/manga/{source_id}/all-chapters/")
        if "/reader/" in html:
            pages.append(html)
            for path in _chapter_page_paths(source_id, html)[:80]:
                try:
                    extra = await _get_text(path)
                    if "/reader/" in extra:
                        pages.append(extra)
                except Exception as exc:
                    logger.info("Mgeko paged chapters skipped source_id=%s path=%s: %s", source_id, path, exc)
            return "\n".join(pages)
    except Exception as exc:
        logger.info("Mgeko all-chapters fallback source_id=%s: %s", source_id, exc)
    return await _get_text(f"/manga/{source_id}/")


def _chapter_page_paths(source_id: str, html: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    current = f"/manga/{source_id}/all-chapters/"
    paths: list[str] = []
    seen = {current.rstrip("/")}
    for link in soup.select("a[href]"):
        href = link.get("href") or ""
        parsed = urlparse(_absolute(href))
        if f"/manga/{source_id}/all-chapters" not in parsed.path:
            continue
        path = parsed.path
        if parsed.query:
            path = f"{path}?{parsed.query}"
        key = path.rstrip("/")
        if key in seen:
            continue
        seen.add(key)
        paths.append(path)
    return paths


_RELATIVE_TIME = re.compile(
    r"\b\d+\s+(?:second|minute|hour|day|week|month|year)s?(?:\s*,\s*\d+\s+(?:second|minute|hour|day|week|month|year)s?)*(?:\s+ago)?\b.*$",
    re.I,
)


def _chapter_title(label: str) -> str:
    """Chapter links read like "1-eng-li 21 hours, 47 minutes": the number,
    a language/group suffix and a scraped "time since" label. None of that is
    a real chapter title, so strip it and let the UI fall back to "Chapter N"."""
    title = re.sub(r"^(?:Chapter:?\s*)?[0-9]+(?:\.[0-9]+)?(?:-[a-z]+)*", "", label or "", flags=re.I).strip()
    title = _RELATIVE_TIME.sub("", title).strip(" -:·|")
    return title


def _parse_chapters(source_id: str, html: str, limit: int) -> list[MangaChapter]:
    soup = BeautifulSoup(html, "html.parser")
    chapters: list[MangaChapter] = []
    seen: set[str] = set()
    for link in soup.select('a[href*="/reader/"]'):
        href = link.get("href") or ""
        slug = _chapter_slug(href)
        if not slug or slug in seen:
            continue
        seen.add(slug)
        chapter = _chapter_number(slug)
        label = _clean(link.get_text(" "))
        title = _chapter_title(label)
        chapters.append(
            MangaChapter(
                source="mgeko",
                source_id=slug,
                series_source_id=source_id,
                title=title,
                chapter=chapter,
                language="en",
                groups=["Mgeko"],
                readable_at=f"{_BASE}/reader/en/{slug}/",
                pages=0,
            )
        )
        if len(chapters) >= limit:
            break
    chapters.sort(key=lambda c: (c.numeric_chapter(), c.source_id), reverse=True)
    return chapters


def _parse_listing(html: str, limit: int) -> list[MangaSearchResult]:
    soup = BeautifulSoup(html, "html.parser")
    rows: list[MangaSearchResult] = []
    seen: set[str] = set()
    for item in soup.select(".novel-item, .comic-item, li"):
        parsed = _search_row(item)
        if not parsed or parsed.source_id in seen:
            continue
        seen.add(parsed.source_id)
        rows.append(parsed)
        if len(rows) >= limit:
            break
    if rows:
        return rows
    for link in soup.select('a[href*="/manga/"]'):
        source_id = _series_slug(link.get("href") or "")
        if not _valid_series_slug(source_id) or source_id in seen:
            continue
        seen.add(source_id)
        title = _listing_title(link.parent or link, link, source_id)
        rows.append(MangaSearchResult(
            source="mgeko",
            source_id=source_id,
            title=title,
            url=f"{_BASE}/manga/{source_id}/",
        ))
        if len(rows) >= limit:
            break
    return rows


def _parse_pages(chapter_id: str, html: str) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    pages: list[dict[str, Any]] = []
    seen: set[str] = set()
    for img in soup.select("#chapter-reader img"):
        url = img.get("src") or img.get("data-src") or img.get("data-original") or ""
        if not url or "sponsor/" in url or "credits-" in url:
            continue
        absolute = _absolute(url)
        if absolute in seen:
            continue
        seen.add(absolute)
        pages.append({
            "index": len(pages),
            "url": absolute,
            "filename": absolute.rsplit("/", 1)[-1],
        })
    return pages


class MgekoSource(MangaSource):
    key = "mgeko"
    label = "Mgeko"
    homepage = _BASE
    default_enabled = True

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text(f"/autocomplete?term={quote_plus(query)}")
        soup = BeautifulSoup(html, "html.parser")
        rows = []
        for item in soup.select(".novel-item"):
            parsed = _search_row(item)
            if parsed:
                rows.append(parsed)
            if len(rows) >= limit:
                break
        return rows

    async def get_series(self, source_id: str) -> MangaSearchResult:
        slug = _series_slug(source_id)
        html = await _get_text(f"/manga/{slug}/")
        series = _parse_series(slug, html)
        try:
            chapters_html = await _get_all_chapters_html(slug)
            chapters = _parse_chapters(slug, chapters_html, 2000)
            if chapters:
                series.latest_chapter = chapters[0].chapter
                series.chapter_count = len(chapters)
        except Exception as exc:
            logger.info("Mgeko series chapter count fallback source_id=%s: %s", slug, exc)
        return series

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        slug = _series_slug(source_id)
        html = await _get_all_chapters_html(slug)
        return _parse_chapters(slug, html, max(1, min(limit, 2000)))

    async def popular(self, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text("/jumbo/manga/")
        return _parse_listing(html, max(1, min(limit, 60)))

    async def get_chapter_pages(self, chapter_id: str, data_saver: bool = True) -> dict:
        slug = _chapter_slug(chapter_id)
        html = await _get_text(f"/reader/en/{slug}/")
        pages = await asyncio.to_thread(_parse_pages, slug, html)
        return {
            "source": self.key,
            "chapter_id": slug,
            "data_saver": data_saver,
            "pages": pages,
            "cache_policy": "URLs are returned for reading; images are not stored by PiMedia.",
        }
