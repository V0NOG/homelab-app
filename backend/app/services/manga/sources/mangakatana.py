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

logger = logging.getLogger("services.manga.mangakatana")

_BASE = "https://mangakatana.com"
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
    match = re.search(r"/manga/([^/?#]+)/?", path)
    return match.group(1) if match else value.strip("/")


def _is_series_href(href: str) -> bool:
    path = urlparse(href).path if str(href or "").startswith("http") else str(href or "")
    slug = _series_slug(path)
    return bool(slug and _valid_series_slug(slug) and path.rstrip("/") == f"/manga/{slug}")


def _valid_series_slug(value: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{2,}\.\d+", value or ""))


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


def _chapter_number(value: str) -> str:
    text = str(value or "")
    for pattern in (
        r"(?:/c|chapter[-\s_:]*)(\d+(?:\.\d+)?)",
        r"\bch(?:apter)?\.?\s*(\d+(?:\.\d+)?)",
    ):
        match = re.search(pattern, text, re.I)
        if match:
            return match.group(1)
    return ""


async def _get_text(path: str) -> str:
    async with httpx.AsyncClient(timeout=18.0, follow_redirects=True, trust_env=False, headers=_HEADERS) as client:
        res = await client.get(_absolute(path))
        res.raise_for_status()
        return res.text


def _title_matches(query: str, title: str) -> bool:
    q = re.sub(r"[^a-z0-9]+", " ", (query or "").lower()).split()
    t = re.sub(r"[^a-z0-9]+", " ", (title or "").lower())
    words = set(t.split())
    return bool(q) and all(word in words or (len(word) > 3 and word in t) for word in q)


def _best_img(node) -> str:
    if not node:
        return ""
    img = node.select_one("img")
    if not img:
        return ""
    for attr in ("data-src", "data-lazy-src", "data-original", "src"):
        value = img.get(attr)
        if value:
            return _absolute(value)
    srcset = img.get("srcset") or img.get("data-srcset") or ""
    if srcset:
        return _absolute(srcset.split(",", 1)[0].strip().split(" ", 1)[0])
    return ""


def _card_for_link(link):
    node = link
    for _ in range(8):
        node = node.parent
        if not node:
            break
        if node.select_one("img") and node.select_one('a[href*="/manga/"]'):
            return node
    return link.parent


def _best_series_link(card, fallback):
    if card:
        links = [link for link in card.select('a[href*="/manga/"]') if _is_series_href(link.get("href") or "")]
        if links:
            titled = [
                link for link in links
                if (_clean(link.get("title")) or _clean(link.get_text(" "))).lower() not in {"", "[cover]", "cover", "first chapter", "last chapter"}
            ]
            return titled[0] if titled else links[0]
    return fallback if _is_series_href(fallback.get("href") or "") else None


def _parse_listing(html: str, limit: int) -> list[MangaSearchResult]:
    soup = BeautifulSoup(html, "html.parser")
    rows: list[MangaSearchResult] = []
    seen: set[str] = set()
    for link in soup.select('a[href*="/manga/"]'):
        if not _is_series_href(link.get("href") or ""):
            continue
        slug = _series_slug(link.get("href") or "")
        if not _valid_series_slug(slug) or slug in seen:
            continue
        card = _card_for_link(link)
        series_link = _best_series_link(card, link)
        if not series_link:
            continue
        slug = _series_slug(series_link.get("href") or "")
        if not _valid_series_slug(slug) or slug in seen:
            continue
        title = _clean(series_link.get("title")) or _clean(series_link.get_text(" "))
        img = card.select_one("img") if card else None
        title = title or _clean(img.get("alt") if img else "") or slug.rsplit(".", 1)[0].replace("-", " ").title()
        if not title or title.lower() in {"manga", "manga directory", "latest update", "[cover]", "cover", "first chapter", "last chapter"}:
            continue
        seen.add(slug)
        text = _clean(card.get_text(" ")) if card else title
        chapters = re.findall(r"(?:Chapter|Ch\.?)\s*([0-9]+(?:\.[0-9]+)?)", text, re.I)
        tags = []
        for tag in re.findall(r"\b(manga|manhwa|manhua|webtoon|action|fantasy|isekai|romance|comedy)\b", text, re.I):
            name = tag.title()
            if name not in tags:
                tags.append(name)
        rows.append(MangaSearchResult(
            source="mangakatana",
            source_id=slug,
            title=title,
            url=f"{_BASE}/manga/{slug}",
            cover_url=_best_img(card),
            latest_chapter=chapters[0] if chapters else "",
            tags=tags[:12] or ["MangaKatana"],
            raw={"listing_text": text[:500]},
        ))
        if len(rows) >= limit:
            break
    return rows


def _parse_series(source_id: str, html: str) -> MangaSearchResult:
    soup = BeautifulSoup(html, "html.parser")
    title = _meta(soup, "og:title") or _meta(soup, "twitter:title") or _meta(soup, "title")
    title = re.sub(r"\s*[-|]\s*MangaKatana\s*$", "", title, flags=re.I).strip() or source_id.rsplit(".", 1)[0].replace("-", " ").title()
    description = _meta(soup, "description") or _meta(soup, "og:description")
    description = re.sub(r"^Summary:\s*", "", description, flags=re.I).strip()
    cover = _meta(soup, "og:image") or _meta(soup, "twitter:image") or _best_img(soup)
    text = _clean(soup.get_text(" "))
    status = ""
    for candidate in ("Ongoing", "Completed", "Hiatus", "Dropped", "Cancelled"):
        if re.search(rf"\b{re.escape(candidate)}\b", text, re.I):
            status = candidate
            break
    tags: list[str] = []
    for link in soup.select('a[href*="/genre/"]'):
        tag = _clean(link.get_text(" "))
        if tag and tag not in tags:
            tags.append(tag)
    chapters = _parse_chapters(source_id, html, 1000)
    return MangaSearchResult(
        source="mangakatana",
        source_id=source_id,
        title=title,
        url=f"{_BASE}/manga/{source_id}",
        cover_url=_absolute(cover),
        description=description,
        status=status,
        latest_chapter=chapters[0].chapter if chapters else "",
        chapter_count=len(chapters),
        tags=tags[:20] or ["MangaKatana"],
        raw={},
    )


def _parse_chapters(source_id: str, html: str, limit: int) -> list[MangaChapter]:
    soup = BeautifulSoup(html, "html.parser")
    chapters: list[MangaChapter] = []
    seen: set[str] = set()
    for link in soup.select("a[href]"):
        href = link.get("href") or ""
        path = urlparse(href).path if href.startswith("http") else href
        if not path or path in seen or f"/manga/{source_id}/" not in path:
            continue
        chapter = _chapter_number(path) or _chapter_number(_clean(link.get_text(" ")))
        if not chapter:
            continue
        seen.add(path)
        label = _clean(link.get_text(" "))
        title = re.sub(r"^(Chapter|Ch\.?)\s*[0-9.]+\s*", "", label, flags=re.I).strip()
        chapters.append(MangaChapter(
            source="mangakatana",
            source_id=_encode_path(path),
            series_source_id=source_id,
            title=title,
            chapter=chapter,
            language="en",
            groups=["MangaKatana"],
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

    candidates: list[str] = []
    for img in soup.select("img"):
        classes = " ".join(img.get("class") or [])
        parent_id = " ".join(str(parent.get("id") or "") for parent in img.parents if getattr(parent, "get", None))
        for attr in ("data-src", "data-lazy-src", "data-original", "src"):
            value = img.get(attr)
            if value and (
                "/imgs/" in value
                or "mangakatana" in value
                or "chapter" in classes.lower()
                or "reader" in parent_id.lower()
            ):
                candidates.append(value)
                break

    quoted_image = re.compile(
        r"""["']((?:(?:https?:)?//|/)[^"']+\.(?:jpg|jpeg|png|webp|avif)(?:\?[^"']*)?)["']""",
        re.I,
    )
    for url in quoted_image.findall(html.replace("\\/", "/")):
        if "mangakatana" in url or "/imgs/" in url:
            candidates.append(url)

    for url in candidates:
        cleaned = url.replace("\\/", "/").replace("&amp;", "&")
        if cleaned.startswith("//"):
            cleaned = "https:" + cleaned
        absolute = _absolute(cleaned)
        lowered = absolute.lower()
        if any(part in lowered for part in ("logo", "banner", "avatar", "favicon", "cover/", "/static/")):
            continue
        if absolute in seen:
            continue
        seen.add(absolute)
        pages.append({
            "index": len(pages),
            "url": absolute,
            "filename": absolute.split("?", 1)[0].rsplit("/", 1)[-1],
        })
    return pages


class MangaKatanaSource(MangaSource):
    key = "mangakatana"
    label = "MangaKatana"
    homepage = _BASE
    default_enabled = True

    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text(f"/?search={quote_plus(query)}&search_by=m_name")
        rows = await asyncio.to_thread(_parse_listing, html, max(1, min(limit, 60)))
        # A search with no hits still renders the site's sidebar and latest
        # listings, so only keep rows whose title actually matches the query.
        return [row for row in rows if _title_matches(query, row.title)][:limit]

    async def get_series(self, source_id: str) -> MangaSearchResult:
        slug = _series_slug(source_id)
        html = await _get_text(f"/manga/{slug}")
        return await asyncio.to_thread(_parse_series, slug, html)

    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        slug = _series_slug(source_id)
        html = await _get_text(f"/manga/{slug}")
        return await asyncio.to_thread(_parse_chapters, slug, html, max(1, min(limit, 2000)))

    async def popular(self, limit: int = 20) -> list[MangaSearchResult]:
        html = await _get_text("/latest")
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
