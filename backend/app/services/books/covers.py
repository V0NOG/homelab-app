"""Real cover art for every book in the PiMedia Books library.

Books used to show a generated gradient card whenever the browser could not
find a cover, and nothing was ever stored on the server. This module gives
each library file a cached cover image, resolved in this order:

1. the cover embedded in the EPUB (most EPUBs ship one),
2. a cover URL the client already had when it downloaded the book,
3. a catalogue lookup (Google Books, Open Library, then Apple Books).

Covers are cached under ``user_data/cache/book-covers-v2`` keyed by the
library-relative path. v2 (Nov 2026) checks image size and shape, so a tiny
thumbnail, a square logo or a publisher banner is no longer kept as the cover
when a catalogue has a proper one. A miss is remembered for a few hours so a book with no
cover anywhere does not trigger a lookup on every page load.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import posixpath
import re
import time
import zipfile
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

import httpx

from app.config import get_settings
from app.services.net_safety import url_is_public_async

logger = logging.getLogger("services.books.covers")

_MAX_IMAGE_BYTES = 8 * 1024 * 1024
_MIN_IMAGE_BYTES = 1024  # smaller than this is a placeholder pixel, not a cover
_MISS_RETRY_SECONDS = 6 * 3600
_IMAGE_EXTS = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}
_LOCKS: dict[str, asyncio.Lock] = {}


def _cache_dir() -> Path:
    path = Path(get_settings().app_user_data_dir) / "cache" / "book-covers-v2"
    path.mkdir(parents=True, exist_ok=True)
    return path


def cover_key(rel: str) -> str:
    rel = str(rel or "").replace("\\", "/").lstrip("/")
    return hashlib.sha1(rel.encode("utf-8")).hexdigest()[:32]


def _sniff_mime(data: bytes) -> str:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return ""


def image_size(data: bytes) -> tuple[int, int] | None:
    """Pixel size of a JPEG, PNG, GIF or WebP, read from its header."""
    try:
        if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 24:
            return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
        if data[:6] in (b"GIF87a", b"GIF89a") and len(data) >= 10:
            return int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) >= 30:
            chunk = data[12:16]
            if chunk == b"VP8X":
                return 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
            if chunk == b"VP8L":
                bits = int.from_bytes(data[21:25], "little")
                return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
            if chunk == b"VP8 ":
                return int.from_bytes(data[26:28], "little") & 0x3FFF, int.from_bytes(data[28:30], "little") & 0x3FFF
        if data.startswith(b"\xff\xd8"):
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                length = int.from_bytes(data[i + 2:i + 4], "big")
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
                if length < 2:
                    return None
                i += 2 + length
    except Exception:
        return None
    return None


def cover_quality(data: bytes) -> str:
    """``good``, ``low`` (too small to look sharp), ``odd`` (not book-shaped,
    such as a square logo or a banner) or ``unknown`` (size unreadable)."""
    size = image_size(data)
    if not size or not size[0] or not size[1]:
        return "unknown"
    width, height = size
    ratio = width / height
    if ratio < 0.4 or ratio > 0.95:
        return "odd"
    if height < 480 or width < 300:
        return "low"
    return "good"


def upgrade_cover_url(url: str) -> str:
    """Ask catalogues for their large image instead of a thumbnail."""
    url = str(url or "").strip()
    if not url:
        return ""
    if "covers.openlibrary.org" in url:
        return re.sub(r"-(S|M)\.jpg", "-L.jpg", url)
    if "books.google" in url or "googleusercontent" in url:
        url = re.sub(r"&edge=curl", "", url)
        if "fife=" not in url:
            url += ("&" if "?" in url else "?") + "fife=w800-h1200"
        return url
    if "mzstatic.com" in url:
        return re.sub(r"/\d+x\d+bb\.", "/1200x1200bb.", url)
    return url


def cached_cover(rel: str) -> Path | None:
    key = cover_key(rel)
    root = _cache_dir()
    for ext in (".jpg", ".png", ".webp", ".gif"):
        path = root / f"{key}{ext}"
        if path.is_file() and path.stat().st_size >= _MIN_IMAGE_BYTES:
            return path
    return None


def _recent_miss(rel: str) -> bool:
    marker = _cache_dir() / f"{cover_key(rel)}.miss"
    try:
        return marker.is_file() and time.time() - marker.stat().st_mtime < _MISS_RETRY_SECONDS
    except OSError:
        return False


def _store(rel: str, data: bytes, mime: str, source: str) -> Path | None:
    ext = _IMAGE_EXTS.get(mime)
    if not ext or len(data) < _MIN_IMAGE_BYTES:
        return None
    root = _cache_dir()
    key = cover_key(rel)
    dest = root / f"{key}{ext}"
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(dest)
    (root / f"{key}.miss").unlink(missing_ok=True)
    logger.info("Stored book cover rel=%s source=%s bytes=%s", rel, source, len(data))
    return dest


def forget(rel: str) -> None:
    """Drop any cached cover when a book leaves the library."""
    key = cover_key(rel)
    root = _cache_dir()
    for path in root.glob(f"{key}.*"):
        path.unlink(missing_ok=True)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def extract_epub_cover(path: Path) -> tuple[bytes, str] | None:
    """Return the EPUB's own cover image, if it declares or contains one.

    Images the book marks as its cover are tried first. Other images are only
    used when they are large and book-shaped, so an inside illustration or a
    site logo is never picked as the cover."""
    best: tuple[bytes, str] | None = None
    for data, mime, declared in _epub_cover_candidates(path):
        quality = cover_quality(data)
        if quality in ("good", "unknown") and (declared or quality == "good"):
            return data, mime
        if declared and quality == "low" and best is None:
            best = (data, mime)
    return best


def _epub_cover_candidates(path: Path):
    try:
        if not zipfile.is_zipfile(path):
            return
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
            opf_path = ""
            if "META-INF/container.xml" in names:
                root = ET.fromstring(archive.read("META-INF/container.xml"))
                for el in root.iter():
                    if _local(el.tag) == "rootfile" and el.get("full-path"):
                        opf_path = el.get("full-path") or ""
                        break
            if not opf_path:
                opf_path = next((n for n in names if n.lower().endswith(".opf")), "")
            declared: list[str] = []
            others: list[str] = []
            if opf_path and opf_path in names:
                opf = ET.fromstring(archive.read(opf_path))
                base = posixpath.dirname(opf_path)
                items: dict[str, dict[str, str]] = {}
                cover_id = ""
                for el in opf.iter():
                    tag = _local(el.tag)
                    if tag == "item":
                        items[el.get("id") or ""] = {k: v for k, v in el.attrib.items()}
                    elif tag == "meta" and (el.get("name") or "").lower() == "cover":
                        cover_id = el.get("content") or ""

                def href(item: dict[str, str]) -> str:
                    return posixpath.normpath(posixpath.join(base, item.get("href") or "")) if item.get("href") else ""

                images = [i for i in items.values() if (i.get("media-type") or "").lower().startswith("image/")]
                # EPUB 3 marks the cover explicitly.
                declared += [href(i) for i in images if "cover-image" in (i.get("properties") or "")]
                # EPUB 2 points at it from <meta name="cover">.
                if cover_id and cover_id in items:
                    declared.append(href(items[cover_id]))
                declared += [href(i) for i in images if re.search(r"cover", (i.get("id") or "") + " " + (i.get("href") or ""), re.IGNORECASE) and not re.search(r"back|logo|oceanofpdf", (i.get("href") or ""), re.IGNORECASE)]
                others += [href(i) for i in images]
            declared += sorted(
                (n for n in names if re.search(r"cover[^/]*\.(jpe?g|png|webp|gif)$", n, re.IGNORECASE) and not re.search(r"back|logo", n, re.IGNORECASE)),
                key=len,
            )
            seen: set[str] = set()
            for name, is_declared in [(n, True) for n in declared] + [(n, False) for n in others]:
                if not name or name in seen or name not in names:
                    continue
                seen.add(name)
                info = archive.getinfo(name)
                if info.file_size > _MAX_IMAGE_BYTES or info.file_size < _MIN_IMAGE_BYTES:
                    continue
                data = archive.read(name)
                mime = _sniff_mime(data)
                if mime:
                    yield data, mime, is_declared
    except Exception as e:
        logger.debug("EPUB cover extraction failed for %s: %s", path, e)


async def fetch_image(url: str) -> tuple[bytes, str] | None:
    url = str(url or "").strip()
    if not url.startswith("https://") and not url.startswith("http://"):
        return None
    if url.startswith("http://"):
        # Catalogue thumbnails (Google Books) are often listed as http://.
        url = "https://" + url[len("http://"):]
    if not await url_is_public_async(url):
        return None
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True, trust_env=False) as client:
            async with client.stream("GET", url, headers={"User-Agent": "PiMedia/1.0 (book covers)"}) as res:
                if res.status_code >= 400:
                    return None
                chunks: list[bytes] = []
                total = 0
                async for chunk in res.aiter_bytes():
                    total += len(chunk)
                    if total > _MAX_IMAGE_BYTES:
                        return None
                    chunks.append(chunk)
        data = b"".join(chunks)
        mime = _sniff_mime(data)
        return (data, mime) if mime and len(data) >= _MIN_IMAGE_BYTES else None
    except Exception as e:
        logger.debug("Cover image fetch failed %s: %s", url, e)
        return None


def guess_identity(rel: str) -> tuple[str, str]:
    """Best-effort title/author from a library filename such as
    ``Fourth Wing - Rebecca Yarros.epub`` or ``_OceanofPDF.com_Title_-_Author.epub``."""
    stem = Path(str(rel or "")).stem
    stem = re.sub(r"(?i)_?oceanofpdf\.com_?", " ", stem)
    stem = re.sub(r"\(\d+\)$", "", stem)
    stem = stem.replace("_", " ")
    stem = re.sub(r"[\[(][^\])]*[\])]", " ", stem)
    stem = " ".join(stem.split())
    parts = [p.strip() for p in re.split(r"\s+-\s+", stem) if p.strip()]
    if len(parts) >= 2:
        return parts[0], parts[1]
    return stem, ""


async def _lookup_url(title: str, author: str, isbn: str = "") -> str:
    from app.services.books import recommendations as book_recommendations

    try:
        return await book_recommendations.find_cover(title, author, isbn)
    except Exception as e:
        logger.debug("Catalogue cover lookup failed for %s: %s", title, e)
        return ""


async def _lookup_urls(title: str, author: str, isbn: str = "") -> list[str]:
    """Large catalogue covers, best source first. Apple Books has sharp art
    for most commercial ebooks; the general lookup covers the rest."""
    from app.services.books import recommendations as book_recommendations

    urls: list[str] = []
    try:
        apple = await book_recommendations._find_apple_books_cover(title, author)
        if apple:
            urls.append(upgrade_cover_url(apple))
    except Exception as e:
        logger.debug("Apple Books cover lookup failed for %s: %s", title, e)
    general = await _lookup_url(title, author, isbn)
    if not general and author:
        general = await _lookup_url(title, "", isbn)
    if general:
        urls.append(upgrade_cover_url(general))
        if general not in urls:
            urls.append(general)
    seen: set[str] = set()
    return [u for u in urls if u and not (u in seen or seen.add(u))]


async def ensure_cover(
    path: Path,
    rel: str,
    *,
    title: str = "",
    author: str = "",
    isbn: str = "",
    hint_url: str = "",
    force: bool = False,
) -> Path | None:
    """Return a cached cover for ``rel``, resolving and storing one if needed."""
    existing = cached_cover(rel)
    if existing:
        return existing
    if not force and _recent_miss(rel):
        return None
    lock = _LOCKS.setdefault(cover_key(rel), asyncio.Lock())
    async with lock:
        existing = cached_cover(rel)
        if existing:
            return existing
        fallback: tuple[bytes, str, str] | None = None

        def keep(image: tuple[bytes, str] | None, source: str) -> Path | None:
            nonlocal fallback
            if not image:
                return None
            quality = cover_quality(image[0])
            if quality in ("good", "unknown"):
                return _store(rel, image[0], image[1], source)
            if quality == "low" and fallback is None:
                fallback = (image[0], image[1], source)
            return None

        if path.suffix.lower() == ".epub":
            stored = keep(await asyncio.to_thread(extract_epub_cover, path), "epub")
            if stored:
                return stored
        if hint_url and not hint_url.startswith("data:"):
            for url in dict.fromkeys([upgrade_cover_url(hint_url), hint_url]):
                stored = keep(await fetch_image(url), "hint")
                if stored:
                    return stored
        if not title:
            title, guessed_author = guess_identity(rel)
            author = author or guessed_author
        for url in await _lookup_urls(title, author, isbn):
            stored = keep(await fetch_image(url), "catalogue")
            if stored:
                return stored
        if fallback:
            stored = _store(rel, fallback[0], fallback[1], fallback[2] + "-low")
            if stored:
                return stored
        try:
            (_cache_dir() / f"{cover_key(rel)}.miss").touch()
        except OSError:
            pass
        return None


def library_cover_url(rel: str, mtime: Any = None) -> str:
    from urllib.parse import quote

    version = f"&v={int(float(mtime))}" if mtime else ""
    return f"/api/v1/books/library-cover?rel={quote(str(rel or ''), safe='')}{version}"
