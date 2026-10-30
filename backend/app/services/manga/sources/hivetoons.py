from __future__ import annotations

import asyncio
import base64
import html as html_lib
import logging
import re
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from app.services.manga.schemas import MangaChapter, MangaSearchResult
from app.services.manga.sources.base import MangaSource

logger = logging.getLogger("services.manga.hivetoons")

_BASE = "https://hivetoons.org"
_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "User-Agent": "Mozilla/5.0 PiMedia Manga Tracker/0.1 (+self-hosted)",
}


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _absolute(url: str) -> str:
    if not url:
        return ""
    return urljoin(_BASE, url)


def _meta(soup: BeautifulSoup, name: str) -> str:
    node = soup.find("meta", attrs={"name": name}) or soup.find("meta", attrs={"property": name})
    return _clean(node.get("content") if node else "")


def _series_slug(url_or_slug: str) -> str:
    value = str(url_or_slug or "").strip()
    path = urlparse(value).path if value.startswith("http") else value
    match = re.search(r"/series/([^/?#]+)/?", path)
    if match:
        return match.group(1)
    return value.strip("/")


def _valid_series_slug(value: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{2,}", value or ""))


def _chapter_number(value: str) -> str:
    match = re.search(r"chapter\s*[-:]?\s*([0-9]+(?:\.[0-9]+)?)", value, re.I)
    if match:
        return match.group(1)
    match = re.search(r"(?:chapter-|/)([0-9]+(?:\.[0-9]+)?)(?:[/?#-]|$)", value, re.I)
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
        value = img.get(attr)
        if value:
            return _absolute(value)
    srcset = img.get("srcset") or img.get("data-srcset") or ""
    if srcset:
        first = srcset.split(",", 1)[0].strip().split(" ", 1)[0]
        return _absolute(first)
    return ""


def _is_share_card(url: str) -> bool:
    lowered = str(url or "").lower()
    return "/og-image/" in lowered or "/og/" in lowered or "opengraph" in lowered


def _series_cover(soup) -> str:
    """The portrait cover, not the og:image share card or the site logo."""
    for img in soup.select('img[alt^="Cover of"], img[alt$=" cover"], img[alt$=" Cover"]'):
        for attr in ("src", "data-src", "data-lazy-src", "data-original"):
            if img.get(attr):
                return _absolute(img.get(attr))
    for img in soup.select("img"):
        src = img.get("src") or img.get("data-src") or ""
        lowered = src.lower()
        if "/upload/" in lowered and "/settings/" not in lowered and "logo" not in lowered and "/banner/" not in lowered:
            return _absolute(src)
    og = _meta(soup, "og:image")
    return "" if _is_share_card(og) else og


def _card_for_link(link):
    node = link
    for _ in range(6):
        node = node.parent
        if not node:
            break
        if node.select_one("img") and node.select('a[href*="/series/"]'):
            return node
    return link.parent


def _card_title(card, link, slug: str) -> str:
    """Prefer explicit series metadata over badges nested in the cover link."""
    candidates = []
    if card:
        title_link = card.select_one(f'a[href*="/series/{slug}"][title]')
        image = card.select_one("img[alt]")
        heading_link = card.select_one(
            f'h1 a[href*="/series/{slug}"], h2 a[href*="/series/{slug}"], '
            f'h3 a[href*="/series/{slug}"], h4 a[href*="/series/{slug}"]'
        )
        candidates.extend([
            title_link.get("title") if title_link else "",
            _clean(heading_link.get_text(" ")) if heading_link else "",
            image.get("alt") if image else "",
        ])
    candidates.extend([link.get("title"), _clean(link.get_text(" ")), slug.replace("-", " ").title()])
    rejected = {"manhwa", "manhua", "manga", "series", "series archive"}
    return next((_clean(value) for value in candidates if _clean(value).lower() not in rejected), slug.replace("-", " ").title())


def _parse_listing(html: str, limit: int) -> list[MangaSearchResult]:
    soup = BeautifulSoup(html, "html.parser")
    rows: list[MangaSearchResult] = []
    seen: set[str] = set()
    for link in soup.select('a[href*="/series/"]'):
        href = link.get("href") or ""
        slug = _series_slug(href)
        if not _valid_series_slug(slug) or slug in seen:
            continue
        card = _card_for_link(link)
        title = _card_title(card, link, slug)
        seen.add(slug)
        text = _clean(card.get_text(" ")) if card else title
        chapters = re.findall(r"Chapter\s+([0-9]+(?:\.[0-9]+)?)", text, re.I)
        latest = chapters[0] if chapters else ""
        status = ""
        for candidate in ("Ongoing", "Completed", "Cancelled", "Dropped", "Mass Released", "Coming Soon", "Hiatus"):
            if re.search(rf"\b{re.escape(candidate)}\b", text, re.I):
                status = candidate
                break
        rows.append(MangaSearchResult(
            source="hivetoons",
            source_id=slug,
            title=title,
            url=f"{_BASE}/series/{slug}",
            cover_url=_best_img(card),
            status=status,
            latest_chapter=latest,
            tags=["HiveToons"],
            raw={"listing_text": text[:500]},
        ))
        if len(rows) >= limit:
            break
    return rows


def _parse_series(source_id: str, html: str) -> MangaSearchResult:
    soup = BeautifulSoup(html, "html.parser")
    title = _meta(soup, "og:title") or _meta(soup, "title") or source_id.replace("-", " ").title()
    title = re.sub(r"\s*[-|]\s*Hive\s*Toon.*$", "", title, flags=re.I).strip() or title
    description = _meta(soup, "description") or _meta(soup, "og:description")
    cover = _series_cover(soup)
    text = _clean(soup.get_text(" "))
    parsed_chapters = _parse_chapters(source_id, html, 1000)
    latest = parsed_chapters[0].chapter if parsed_chapters else ""
    status = ""
    for candidate in ("Ongoing", "Completed", "Cancelled", "Dropped", "Mass Released", "Coming Soon", "Hiatus"):
        if re.search(rf"\b{re.escape(candidate)}\b", text, re.I):
            status = candidate
            break
    tags = []
    for link in soup.select('a[href*="genre"], a[href*="type="]'):
        tag = _clean(link.get_text(" "))
        if tag and tag not in tags:
            tags.append(tag)
    return MangaSearchResult(
        source="hivetoons",
        source_id=source_id,
        title=title,
        url=f"{_BASE}/series/{source_id}",
        cover_url=_absolute(cover),
        description=description,
        status=status,
        latest_chapter=latest,
        chapter_count=len(parsed_chapters),
        tags=tags[:20] or ["HiveToons"],
    )


def _embedded_chapter_metadata(html: str) -> dict[str, dict[str, str]]:
    """Read exact chapter metadata serialized into HiveToons' Astro payload."""
    decoded = html_lib.unescape(html)
    rows: dict[str, dict[str, str]] = {}
    pattern = re.compile(
        r'"number":\[0,"?([0-9]+(?:\.[0-9]+)?)"?\].{0,500}?'
        r'"title":\[0,(?:"([^"]*)"|null)\].{0,500}?'
        r'"createdAt":\[0,"([^"]+)"\]',
        re.S,
    )
    for match in pattern.finditer(decoded):
        rows[match.group(1)] = {"title": _clean(match.group(2)), "published_at": _clean(match.group(3))}
    return rows


def _parse_chapters(source_id: str, html: str, limit: int) -> list[MangaChapter]:
    soup = BeautifulSoup(html, "html.parser")
    metadata = _embedded_chapter_metadata(html)
    chapters: list[MangaChapter] = []
    seen: set[str] = set()
    selector = 'a[href*="chapter"], a[href*="/read/"], a[href*="/reader/"]'
    for link in soup.select(selector):
        href = link.get("href") or ""
        path = urlparse(href).path if href.startswith("http") else href
        if not path or path in seen:
            continue
        if f"/series/{source_id}" not in path and "/chapter" not in path and "/read/" not in path and "/reader/" not in path:
            continue
        label = _clean(link.get_text(" "))
        # "Start Reading Chapter 0" / "Continue Chapter 12" call-to-action buttons.
        label = re.sub(r"^(?:start|continue)\s+reading\s+", "", label, flags=re.I)
        chapter = _chapter_number(label) or _chapter_number(path)
        if not chapter:
            continue
        seen.add(path)
        title = re.sub(r"^Chapter\s+[0-9.]+\s*", "", label, flags=re.I).strip()
        time_node = link.find("time") or (link.parent.find("time") if link.parent else None)
        chapter_metadata = metadata.get(chapter) or {}
        title = chapter_metadata.get("title") or re.sub(r"\s+New$", "", title, flags=re.I).strip()
        published_at = chapter_metadata.get("published_at") or _clean(time_node.get("datetime") if time_node else "")
        chapters.append(MangaChapter(
            source="hivetoons",
            source_id=_encode_path(path),
            series_source_id=source_id,
            title=title,
            chapter=chapter,
            language="en",
            groups=["HiveToons"],
            readable_at=_absolute(path),
            published_at=published_at,
            pages=0,
        ))
        if len(chapters) >= limit:
            break
    chapters = _fill_chapter_gaps(source_id, chapters)
    chapters.sort(key=lambda c: (c.numeric_chapter(), c.source_id), reverse=True)
    return chapters[:limit]


def _fill_chapter_gaps(source_id: str, chapters: list[MangaChapter]) -> list[MangaChapter]:
    """The series page only renders the newest ~25 chapters ("Show All" loads the
    rest client-side), but every chapter lives at /series/<slug>/chapter-<n>.
    Add the missing whole-numbered chapters so the list starts at chapter 1."""
    numbers = {c.numeric_chapter() for c in chapters if c.numeric_chapter() >= 0}
    if not numbers:
        return chapters
    first = 0 if 0 in numbers else 1
    filled = list(chapters)
    for number in range(first, int(max(numbers))):
        if float(number) in numbers:
            continue
        path = f"/series/{source_id}/chapter-{number}"
        filled.append(MangaChapter(
            source="hivetoons",
            source_id=_encode_path(path),
            series_source_id=source_id,
            chapter=str(number),
            language="en",
            groups=["HiveToons"],
            readable_at=_absolute(path),
        ))
    return filled


def _parse_pages(html: str) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    page_text = _clean(soup.get_text(" "))
    if re.search(r"\b(premium|unlock this chapter|waiting to be unlocked|paid)\b", page_text, re.I):
        return []
    pages: list[dict[str, Any]] = []
    seen: set[str] = set()
    for img in soup.select("img"):
        url = ""
        for attr in ("src", "data-src", "data-lazy-src", "data-original"):
            if img.get(attr):
                url = img.get(attr)
                break
        if not url:
            continue
        absolute = _absolute(url)
        lowered = absolute.lower()
        if any(part in lowered for part in ("logo", "avatar", "favicon", "opengraphimage", "iconify.design", "/theme/", "/series/featured/")):
            continue
        # Chapter pages live under either .../chapter/... or, since late 2026,
        # .../upload/series/<slug>/<uuid>/page-NNNN_....webp.
        if "storage.hivetoon.com" in lowered and "/chapter/" not in lowered and "/page-" not in lowered:
            continue
        if absolute in seen:
            continue
        seen.add(absolute)
        pages.append({"index": len(pages), "url": absolute, "filename": absolute.rsplit("/", 1)[-1]})
    return pages


class HiveToonsSource(MangaSource):
    key = "hivetoons"
    label = "HiveToons"
    homepage = _BASE
    default_enabled = True

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text(f"/series?searchTerm={quote_plus(query)}")
        rows = await asyncio.to_thread(_parse_listing, html, max(1, min(limit, 60)))
        q = query.lower()
        return [row for row in rows if q in row.title.lower()][:limit] or rows[:limit]

    async def get_series(self, source_id: str) -> MangaSearchResult:
        slug = _series_slug(source_id)
        html = await _get_text(f"/series/{slug}")
        return await asyncio.to_thread(_parse_series, slug, html)

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        slug = _series_slug(source_id)
        html = await _get_text(f"/series/{slug}")
        return await asyncio.to_thread(_parse_chapters, slug, html, max(1, min(limit, 2000)))

    async def popular(self, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text("/series")
        rows = await asyncio.to_thread(_parse_listing, html, max(1, min(limit, 60)))

        async def hydrate(row: MangaSearchResult) -> MangaSearchResult:
            try:
                detail_html = await asyncio.wait_for(_get_text(f"/series/{row.source_id}"), timeout=3.25)
                detail = await asyncio.to_thread(_parse_series, row.source_id, detail_html)
                # The listing card already carries the portrait cover.
                if row.cover_url and not _is_share_card(row.cover_url):
                    detail.cover_url = row.cover_url
                if not detail.latest_chapter:
                    detail.latest_chapter = row.latest_chapter
                if not detail.status:
                    detail.status = row.status
                return detail
            except Exception as exc:
                logger.info("HiveToons recommendation metadata fallback source_id=%s: %s", row.source_id, exc)
                return row

        # The recommendation shelf needs real titles and descriptions. Fetching
        # details concurrently keeps this within the registry's short source timeout.
        return list(await asyncio.gather(*(hydrate(row) for row in rows)))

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
