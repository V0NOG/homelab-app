"""Real cover art for every book in the PiMedia Books library.

Books used to show a generated gradient card whenever the browser could not
find a cover, and nothing was ever stored on the server. This module gives
each library file a cached cover image, resolved in this order:

1. the cover embedded in the EPUB (most EPUBs ship one),
2. a cover URL the client already had when it downloaded the book,
3. a catalogue lookup (Google Books, Open Library, then Apple Books).

Covers are cached under ``user_data/cache/book-covers-v1`` keyed by the
library-relative path. A miss is remembered for a few hours so a book with no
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
    path = Path(get_settings().app_user_data_dir) / "cache" / "book-covers-v1"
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
    """Return the EPUB's own cover image, if it declares or contains one."""
    try:
        if not zipfile.is_zipfile(path):
            return None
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
            candidates: list[str] = []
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
                candidates += [href(i) for i in images if "cover-image" in (i.get("properties") or "")]
                # EPUB 2 points at it from <meta name="cover">.
                if cover_id and cover_id in items:
                    candidates.append(href(items[cover_id]))
                candidates += [href(i) for i in images if "cover" in ((i.get("id") or "") + (i.get("href") or "")).lower()]
                candidates += [href(i) for i in images]
            candidates += sorted(
                (n for n in names if re.search(r"cover[^/]*\.(jpe?g|png|webp|gif)$", n, re.IGNORECASE)),
                key=len,
            )
            for name in candidates:
                if not name or name not in names:
                    continue
                info = archive.getinfo(name)
                if info.file_size > _MAX_IMAGE_BYTES or info.file_size < _MIN_IMAGE_BYTES:
                    continue
                data = archive.read(name)
                mime = _sniff_mime(data)
                if mime:
                    return data, mime
    except Exception as e:
        logger.debug("EPUB cover extraction failed for %s: %s", path, e)
    return None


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
        if path.suffix.lower() == ".epub":
            embedded = await asyncio.to_thread(extract_epub_cover, path)
            if embedded:
                stored = _store(rel, embedded[0], embedded[1], "epub")
                if stored:
                    return stored
        if hint_url and not hint_url.startswith("data:"):
            image = await fetch_image(hint_url)
            if image:
                stored = _store(rel, image[0], image[1], "hint")
                if stored:
                    return stored
        if not title:
            title, guessed_author = guess_identity(rel)
            author = author or guessed_author
        url = await _lookup_url(title, author, isbn)
        if not url and author:
            url = await _lookup_url(title, "", isbn)
        if url:
            image = await fetch_image(url)
            if image:
                stored = _store(rel, image[0], image[1], "catalogue")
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
