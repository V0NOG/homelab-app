"""Cover art for audiobooks in the library.

Order: the publisher's audiobook art from Apple Books (title and author must
match), then an image file in the book's folder (cover.jpg, folder.jpg, ...), then
art embedded in the audio files (M4B/M4A ``covr``, MP3 ``APIC``, FLAC and
Ogg pictures), then a catalogue lookup by title and author. The result is
cached next to the ebook covers under its own ``audiobook:`` key.

Audiobook art is usually square, so it is judged by its own rule instead of
the portrait-book rule in :mod:`covers`.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import re
from pathlib import Path

from app.services.books import covers

logger = logging.getLogger("services.books.audiobook_covers")

_FOLDER_NAMES = ("cover", "folder", "front", "album", "artwork", "poster")
_IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
_MAX_FOLDER_IMAGE = 15 * 1024 * 1024
_MAX_AUDIO_FILES = 4


def cache_key(book_id: str) -> str:
    return f"audiobook:{book_id}"


def cover_quality(data: bytes) -> str:
    """``good``, ``low``, ``odd`` or ``unknown`` for square-ish audiobook art."""
    size = covers.image_size(data)
    if not size or not size[0] or not size[1]:
        return "unknown"
    width, height = size
    ratio = width / height
    if ratio < 0.5 or ratio > 1.6:
        return "odd"
    if min(width, height) < 300:
        return "low"
    return "good"


def _read_image_file(path: Path) -> tuple[bytes, str] | None:
    try:
        if not path.is_file() or path.stat().st_size > _MAX_FOLDER_IMAGE:
            return None
        data = path.read_bytes()
    except OSError:
        return None
    mime = covers._sniff_mime(data)
    return (data, mime) if mime and len(data) >= covers._MIN_IMAGE_BYTES else None


def folder_cover(folder: Path) -> tuple[bytes, str] | None:
    """A cover image saved alongside the audio files."""
    try:
        images = [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in _IMAGE_SUFFIXES]
    except OSError:
        return None
    if not images:
        return None

    def rank(path: Path) -> tuple[int, int]:
        stem = path.stem.lower()
        named = next((i for i, name in enumerate(_FOLDER_NAMES) if stem == name or stem.startswith(name)), len(_FOLDER_NAMES))
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        return named, -size

    for path in sorted(images, key=rank):
        image = _read_image_file(path)
        if image and cover_quality(image[0]) != "odd":
            return image
    return None


def embedded_cover(path: Path) -> tuple[bytes, str] | None:
    """Artwork stored inside an audio file's tags."""
    try:
        import mutagen
        from mutagen.flac import Picture
    except Exception:  # pragma: no cover - mutagen is a pinned dependency
        return None
    try:
        audio = mutagen.File(str(path))
    except Exception as e:
        logger.debug("Could not read audio info from %s: %s", path, e)
        audio = None
    tags = getattr(audio, "tags", None) if audio is not None else None
    if tags is None:
        # Some MP3s have tags but frames mutagen cannot sync to; read ID3 alone.
        try:
            from mutagen.id3 import ID3

            tags = ID3(str(path))
        except Exception:
            tags = None
    if audio is None and tags is None:
        return None
    blobs: list[bytes] = []
    try:
        if tags is not None and hasattr(tags, "getall"):  # ID3 (MP3)
            frames = tags.getall("APIC")
            frames.sort(key=lambda f: 0 if getattr(f, "type", 0) == 3 else 1)
            blobs.extend(bytes(f.data) for f in frames)
        if tags is not None and "covr" in tags:  # MP4 / M4B
            blobs.extend(bytes(c) for c in tags["covr"])
        for picture in getattr(audio, "pictures", []) or []:  # FLAC
            blobs.append(bytes(picture.data))
        if tags is not None and "metadata_block_picture" in tags:  # Ogg / Opus
            for raw in tags["metadata_block_picture"]:
                try:
                    blobs.append(bytes(Picture(base64.b64decode(raw)).data))
                except Exception:
                    continue
    except Exception as e:
        logger.debug("Could not read artwork from %s: %s", path, e)
    for data in blobs:
        mime = covers._sniff_mime(data)
        if mime and len(data) >= covers._MIN_IMAGE_BYTES:
            return data, mime
    return None


def guess_identity(name: str) -> tuple[str, str]:
    """Title and author from a folder name like ``Andy Weir - Project Hail Mary``
    or ``Project Hail Mary (Unabridged)``."""
    stem = re.sub(r"[\[(][^\])]*[\])]", " ", str(name or ""))
    stem = re.sub(r"(?i)\b(unabridged|audiobook|m4b|mp3)\b", " ", stem)
    stem = " ".join(stem.replace("_", " ").split())
    parts = [p.strip() for p in re.split(r"\s+-\s+", stem) if p.strip()]
    if len(parts) >= 2:
        # Folders are named either "Author - Title" or "Title - Author". A
        # short first part with no digits is most often the author.
        first, second = parts[0], parts[1]
        if len(first.split()) <= 3 and not re.search(r"\d", first):
            return second, first
        return first, second
    return stem, ""


def _identity(root: Path, book_id: str, tracks: list[Path], title: str, author: str) -> tuple[str, str]:
    if title:
        return title, author
    folder = tracks[0].parent if tracks else None
    name = folder.name if folder is not None and folder.resolve() != root.resolve() else (tracks[0].stem if tracks else book_id)
    guessed_title, guessed_author = guess_identity(name)
    return guessed_title, author or guessed_author


async def _apple_audiobook_urls(title: str, author: str) -> list[str]:
    """The publisher's own audiobook art from Apple Books (1200px), only when
    title and author match. Tried before art inside the files, which is often
    small, cropped or a random rip's artwork."""
    import httpx

    from app.services.books import catalog_covers

    if not title:
        return []
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=True, trust_env=False) as client:
            return await catalog_covers._apple(client, catalog_covers.clean_title(title)[:200], author[:120], "audiobook")
    except Exception as exc:
        logger.debug("Apple audiobook cover lookup failed for %s: %s", title, exc)
        return []


# Marks a cached cover that already had the Apple Books check, so covers
# saved before that check existed get it once (in the background).
def _apple_marker(key: str) -> Path:
    return covers._cache_dir() / f"{covers.cover_key(key)}.apple"


_UPGRADES: dict[str, asyncio.Task] = {}


def upgrade_pending(book_id: str) -> bool:
    """True while a background look for better art runs for this book, so
    the answer is not cached by the browser or the service worker."""
    task = _UPGRADES.get(cache_key(book_id))
    return bool(task and not task.done())


async def ensure_cover(
    root: Path,
    book_id: str,
    tracks: list[Path],
    *,
    title: str = "",
    author: str = "",
    force: bool = False,
) -> Path | None:
    key = cache_key(book_id)
    existing = covers.cached_cover(key)
    if existing and not force and not covers.needs_upgrade(key, existing, cover_quality):
        if not _apple_marker(key).exists() and key not in _UPGRADES:
            # Serve today's cover now; look for the publisher's art behind it.
            task = asyncio.create_task(ensure_cover(root, book_id, tracks, title=title, author=author, force=True))
            _UPGRADES[key] = task
            task.add_done_callback(lambda t, k=key: _UPGRADES.pop(k, None))
        return existing
    if not existing and not force and covers._recent_miss(key):
        return None
    lock = covers._LOCKS.setdefault(covers.cover_key(key), asyncio.Lock())
    async with lock:
        current = covers.cached_cover(key)
        if current and current != existing and not force:
            return current
        fallback: tuple[bytes, str, str] | None = None

        def keep(image: tuple[bytes, str] | None, source: str) -> Path | None:
            nonlocal fallback
            if not image:
                return None
            quality = cover_quality(image[0])
            if quality in ("good", "unknown"):
                return covers._store(key, image[0], image[1], source)
            if quality == "low" and fallback is None:
                fallback = (image[0], image[1], source)
            return None

        title, author = _identity(root, book_id, tracks, title, author)
        apple = await _apple_audiobook_urls(title, author)
        try:
            _apple_marker(key).touch()
        except OSError:
            pass
        for url in apple:
            stored = keep(await covers.fetch_image(url), "apple-audiobook")
            if stored:
                return stored
        folder = tracks[0].parent if tracks else None
        if folder is not None and folder.resolve() != root.resolve():
            stored = keep(await asyncio.to_thread(folder_cover, folder), "folder")
            if stored:
                return stored
        for track in tracks[:_MAX_AUDIO_FILES]:
            stored = keep(await asyncio.to_thread(embedded_cover, track), "embedded")
            if stored:
                return stored
        if title:
            for url in await covers._lookup_urls(title, author, "", kind="audiobook"):
                if url in apple:
                    continue
                stored = keep(await covers.fetch_image(url), "catalogue")
                if stored:
                    return stored
        if existing and (not fallback or covers._image_area(fallback[0]) <= covers._image_area(existing.read_bytes())):
            return existing
        if fallback:
            stored = covers._store(key, fallback[0], fallback[1], fallback[2] + "-low")
            if stored:
                return stored
        try:
            (covers._cache_dir() / f"{covers.cover_key(key)}.miss").touch()
        except OSError:
            pass
        return None


def cover_url(book_id: str, mtime: float | int | None = None) -> str:
    from urllib.parse import quote

    version = f"&v={int(float(mtime))}" if mtime else ""
    # r=2: Apple Books audiobook art first (browsers drop older copies).
    return f"/api/v1/books/audiobook-cover?id={quote(str(book_id or ''), safe='')}{version}&r=2"
