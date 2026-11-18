"""Sharp cover art for any book or audiobook, in or out of the library.

Search results, recommendations, detail pages and download sheets show
titles PiMedia does not have a file for yet, so there is no EPUB or audio
file to take the art from. They used to show whatever thumbnail the client
happened to have (often a 128px Google Books image stretched to 400px, or
nothing at all). This module looks the title up in public catalogues, keeps
the first image that is large enough to look sharp, caches it on the server
and serves it from ``/api/v1/books/catalog-cover``.

Sources, best first:

* audiobooks: Apple Books audiobooks (square 1200px art), then the ebook
  sources below;
* books: a cover URL the client already had (upgraded to its large size),
  Apple Books (1200px), Open Library (by ISBN, then by title search), then
  Google Books (asked for a large image).

Every source is free and needs no key. A title with no art anywhere gets a
generated cover (title and author on a gradient) so no item is left blank.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from html import escape
from pathlib import Path
from typing import Any

import httpx

from app.services.books import covers, recommendations

logger = logging.getLogger("services.books.catalog_covers")

APPLE_SEARCH = "https://itunes.apple.com/search"
OPEN_LIBRARY_SEARCH = "https://openlibrary.org/search.json"
GOOGLE_BOOKS = "https://www.googleapis.com/books/v1/volumes"
_UA = {"User-Agent": "PiMedia/1.0 (cover art)"}
_MISS_RETRY_SECONDS = 30 * 60
_LOW_RETRY_SECONDS = 24 * 3600


def _norm(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").casefold()).strip()


def clean_title(title: str) -> str:
    """Drop edition noise ("(Unabridged)", "[m4b]", "Book 1 of ...") that
    stops catalogue searches from matching."""
    title = str(title or "")
    title = re.sub(r"[\[(][^\])]*[\])]", " ", title)
    title = re.sub(r"(?i)\b(unabridged|abridged|audiobook|m4b|mp3|epub|pdf|azw3|mobi|retail)\b", " ", title)
    title = re.sub(r"\s*[:|]\s*a novel\b.*$", "", title, flags=re.IGNORECASE)
    return " ".join(title.replace("_", " ").split()).strip(" -:")


def _clean_isbn(value: Any) -> str:
    text = re.sub(r"[^0-9Xx]", "", str(value or ""))
    return text.upper() if len(text) in (10, 13) else ""


def _title_matches(want: str, got: str) -> bool:
    want, got = _norm(want), _norm(got)
    if not want or not got:
        return False
    if want == got or got.startswith(want) or want.startswith(got):
        return True
    # "Fourth Wing (The Empyrean, #1)" vs "Fourth Wing": main title before ':'
    want_main = _norm(want.split(":")[0])
    got_main = _norm(got.split(":")[0])
    return bool(want_main) and (want_main == got_main or got_main.startswith(want_main + " "))


def _author_matches(want: str, got: str) -> bool:
    want, got = _norm(want), _norm(got)
    if not want or not got:
        return True
    if want in got or got in want:
        return True
    # Match on surname: "R. Yarros" / "Rebecca Yarros".
    return want.split()[-1] in got.split()


# 800px is sharp on a retina cover card and detail page; 1200px art was
# 3-4x the bytes for no visible gain and made every page of covers slow to
# arrive over the Mac's Wi-Fi.
APPLE_SIZE = 800


def apple_large(url: str) -> str:
    return re.sub(r"/\d+x\d+(bb|cc|sr)?\.(jpg|png|webp)", rf"/{APPLE_SIZE}x{APPLE_SIZE}bb.\2", str(url or ""))


async def _get_json(client: httpx.AsyncClient, url: str, params: dict[str, Any]) -> Any:
    try:
        res = await client.get(url, params=params, headers=_UA)
        if res.status_code >= 400:
            return {}
        return res.json()
    except Exception as e:
        logger.debug("Catalogue request failed %s: %s", url, e)
        return {}


async def _apple(client: httpx.AsyncClient, title: str, author: str, media: str) -> list[str]:
    data = await _get_json(client, APPLE_SEARCH, {
        "term": f"{title} {author}".strip(),
        "media": media,
        "entity": media,
        "limit": 10,
        "country": "us",
    })
    out: list[str] = []
    for row in (data.get("results") or []) if isinstance(data, dict) else []:
        if not isinstance(row, dict):
            continue
        got_title = row.get("collectionName") if media == "audiobook" else row.get("trackName")
        got_title = str(got_title or row.get("trackName") or row.get("collectionName") or "")
        got_title = clean_title(got_title)
        if not _title_matches(title, got_title):
            continue
        if not _author_matches(author, str(row.get("artistName") or "")):
            continue
        art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "")
        if art:
            out.append(apple_large(art))
        if len(out) >= 2:
            break
    return out


async def _open_library(client: httpx.AsyncClient, title: str, author: str, isbn: str) -> list[str]:
    out: list[str] = []
    if isbn:
        out.append(f"https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg?default=false")
    params: dict[str, Any] = {"title": title, "limit": 5, "fields": "title,author_name,cover_i,cover_edition_key,isbn"}
    if author:
        params["author"] = author
    data = await _get_json(client, OPEN_LIBRARY_SEARCH, params)
    docs = (data.get("docs") or []) if isinstance(data, dict) else []
    if not docs and author:
        data = await _get_json(client, OPEN_LIBRARY_SEARCH, {"q": f"{title} {author}", "limit": 5, "fields": "title,author_name,cover_i,cover_edition_key,isbn"})
        docs = (data.get("docs") or []) if isinstance(data, dict) else []
    for doc in docs:
        if not isinstance(doc, dict):
            continue
        if not _title_matches(title, str(doc.get("title") or "")):
            continue
        if not _author_matches(author, " ".join(str(a) for a in (doc.get("author_name") or []))):
            continue
        art = recommendations._cover_url(doc)
        if art:
            out.append(covers.upgrade_cover_url(art))
        if len(out) >= 3:
            break
    return out


async def _google(client: httpx.AsyncClient, title: str, author: str, isbn: str) -> list[str]:
    if isbn:
        query = f"isbn:{isbn}"
    else:
        query = f'intitle:"{title}"' + (f' inauthor:"{author}"' if author else "")
    params: dict[str, Any] = {"q": query, "maxResults": 5, "printType": "books", "projection": "lite"}
    try:
        from app.config import get_settings

        key = (get_settings().google_books_api_key or "").strip()
        if key:
            params["key"] = key
    except Exception:
        pass
    data = await _get_json(client, GOOGLE_BOOKS, params)
    out: list[str] = []
    for item in (data.get("items") or []) if isinstance(data, dict) else []:
        info = item.get("volumeInfo") if isinstance(item, dict) else None
        if not isinstance(info, dict):
            continue
        if not isbn and not _title_matches(title, str(info.get("title") or "")):
            continue
        if not isbn and not _author_matches(author, " ".join(str(a) for a in (info.get("authors") or []))):
            continue
        links = info.get("imageLinks") or {}
        url = links.get("extraLarge") or links.get("large") or links.get("medium") or links.get("thumbnail") or links.get("smallThumbnail") if isinstance(links, dict) else ""
        if url:
            out.append(covers.upgrade_cover_url(str(url).replace("http://", "https://")))
        if len(out) >= 2:
            break
    return out


async def catalogue_urls(title: str, author: str = "", isbn: str = "", kind: str = "book") -> list[str]:
    """Large cover image URLs for a title, best source first."""
    title = clean_title(title)[:200]
    author = " ".join(str(author or "").split())[:120]
    isbn = _clean_isbn(isbn)
    if not title and not isbn:
        return []
    async with httpx.AsyncClient(timeout=5.0, follow_redirects=True, trust_env=False) as client:
        jobs = []
        if kind == "audiobook" and title:
            jobs.append(_apple(client, title, author, "audiobook"))
        if title:
            jobs.append(_apple(client, title, author, "ebook"))
        jobs.append(_open_library(client, title, author, isbn))
        jobs.append(_google(client, title, author, isbn))
        results = await asyncio.gather(*jobs, return_exceptions=True)
    urls: list[str] = []
    for result in results:
        if isinstance(result, list):
            urls.extend(result)
    seen: set[str] = set()
    return [u for u in urls if u and not (u in seen or seen.add(u))]


def _quality(data: bytes, kind: str) -> str:
    if kind == "audiobook":
        from app.services.books import audiobook_covers

        return audiobook_covers.cover_quality(data)
    return covers.cover_quality(data)


def _area(data: bytes) -> int:
    size = covers.image_size(data) or (0, 0)
    return size[0] * size[1]


def _head(path: Path, size: int = 65536) -> bytes:
    """First bytes of a cached cover: enough for its pixel size, without
    reading the whole image on every request."""
    try:
        with path.open("rb") as fh:
            return fh.read(size)
    except OSError:
        return b""


# At most a few catalogue lookups at once: a page of 40 uncached covers used
# to start 40 x 4 catalogue searches plus image downloads together.
_SLOTS: dict[int, asyncio.Semaphore] = {}
_INFLIGHT: dict[str, asyncio.Task] = {}
_MAX_LOOKUPS = 4


def _slots() -> asyncio.Semaphore:
    loop_id = id(asyncio.get_running_loop())
    sem = _SLOTS.get(loop_id)
    if sem is None:
        _SLOTS.clear()
        sem = _SLOTS[loop_id] = asyncio.Semaphore(_MAX_LOOKUPS)
    return sem


def cached_catalog_state(title: str, author: str = "", isbn: str = "", kind: str = "book") -> tuple[Path | None, bool]:
    """``(cached cover, worth looking again)`` for a title, without any
    network. Looking again means the art is soft and was last checked more
    than a day ago."""
    kind = "audiobook" if kind == "audiobook" else "book"
    key = catalog_key(title, author, isbn, kind)
    path = covers.cached_cover(key)
    if not path:
        return None, False
    soft = _quality(_head(path), kind) == "low" and not _fresh(_marker(key, "low"), _LOW_RETRY_SECONDS)
    return path, soft


def lookup_task(title: str, author: str = "", isbn: str = "", *, kind: str = "book", hint_url: str = "", force: bool = False) -> asyncio.Task:
    """One shared lookup per title: repeat requests for the same cover wait
    on the same task instead of queueing another lookup."""
    kind = "audiobook" if kind == "audiobook" else "book"
    key = catalog_key(title, author, isbn, kind)
    task = _INFLIGHT.get(key)
    if task is not None and not task.done():
        return task

    async def run() -> Path | None:
        async with _slots():
            return await ensure_catalog_cover(title, author, isbn, kind=kind, hint_url=hint_url, force=force)

    task = asyncio.ensure_future(run())
    _INFLIGHT[key] = task
    task.add_done_callback(lambda t, k=key: _INFLIGHT.pop(k, None) if _INFLIGHT.get(k) is t else None)
    return task


def catalog_key(title: str, author: str = "", isbn: str = "", kind: str = "book") -> str:
    kind = "audiobook" if kind == "audiobook" else "book"
    isbn = _clean_isbn(isbn)
    ident = isbn or f"{_norm(clean_title(title))}|{_norm(author)}"
    return f"catalog:{kind}:{ident}"


def _marker(key: str, suffix: str) -> Path:
    return covers._cache_dir() / f"{covers.cover_key(key)}.{suffix}"


def _fresh(path: Path, seconds: int) -> bool:
    try:
        return path.is_file() and time.time() - path.stat().st_mtime < seconds
    except OSError:
        return False


async def ensure_catalog_cover(
    title: str,
    author: str = "",
    isbn: str = "",
    *,
    kind: str = "book",
    hint_url: str = "",
    force: bool = False,
) -> Path | None:
    """Cached sharp cover for a title, or None when no catalogue has one."""
    kind = "audiobook" if kind == "audiobook" else "book"
    key = catalog_key(title, author, isbn, kind)
    existing = covers.cached_cover(key)
    # A soft cover is kept, but looked for again once a day in case a
    # catalogue has added a better one.
    if existing and (force or _quality(_head(existing), kind) != "low" or _fresh(_marker(key, "low"), _LOW_RETRY_SECONDS)):
        return existing
    if not existing and not force and _fresh(_marker(key, "miss-v2"), _MISS_RETRY_SECONDS):
        return None
    lock = covers._LOCKS.setdefault(covers.cover_key(key), asyncio.Lock())
    async with lock:
        again = covers.cached_cover(key)
        if again and again != existing:
            return again
        best: tuple[bytes, str] | None = None
        seen: set[str] = set()

        async def try_candidates(candidates: list[str]) -> Path | None:
            nonlocal best
            for url in candidates:
                if not url or url in seen:
                    continue
                seen.add(url)
                image = await covers.fetch_image(url)
                if not image:
                    continue
                quality = _quality(image[0], kind)
                if quality in ("good", "unknown"):
                    _marker(key, "low").unlink(missing_ok=True)
                    return covers._store(key, image[0], image[1], "catalog")
                if quality == "low" and (best is None or _area(image[0]) > _area(best[0])):
                    best = image
            return None

        known_isbn = _clean_isbn(isbn)
        direct = [f"https://covers.openlibrary.org/b/isbn/{known_isbn}-L.jpg?default=false"] if known_isbn else []
        if hint_url.startswith(("https://", "http://")):
            direct.extend([covers.upgrade_cover_url(hint_url), hint_url])
        if direct:
            try:
                async with asyncio.timeout(2):
                    art = await try_candidates(direct)
                    if art:
                        return art
            except TimeoutError:
                # Let the catalogue proceed even if the first image was slow.
                seen.difference_update(direct)
        if best and existing is None:
            existing = covers._store(key, best[0], best[1], "catalog-low")
        found = await try_candidates([*await catalogue_urls(title, author, isbn, kind), *direct])
        if found:
            return found
        if existing and (best is None or _area(best[0]) <= _area(_head(existing))):
            _marker(key, "low").touch()
            return existing
        if best:
            stored = covers._store(key, best[0], best[1], "catalog-low")
            _marker(key, "low").touch()
            return stored
        try:
            _marker(key, "miss-v2").touch()
        except OSError:
            pass
        return None


_PALETTES = [
    ("#243b55", "#d6a25e"),
    ("#315f53", "#a6d6b8"),
    ("#5c3a6f", "#d9b3ff"),
    ("#6d3f2b", "#e2b173"),
    ("#243f6b", "#89c2ff"),
    ("#602f46", "#f0a9bf"),
]


def generated_cover_svg(title: str, author: str = "", kind: str = "book") -> str:
    """A clean title card for a book no catalogue has art for."""
    title = clean_title(title) or "Untitled"
    author = " ".join(str(author or "").split())
    digest = int(hashlib.sha1(f"{title}|{author}".lower().encode("utf-8")).hexdigest()[:8], 16)
    a, b = _PALETTES[digest % len(_PALETTES)]
    square = kind == "audiobook"
    width, height = (600, 600) if square else (400, 600)
    lines: list[str] = []
    line = ""
    for word in title.split():
        nxt = f"{line} {word}".strip()
        if len(nxt) > 16 and line:
            lines.append(line)
            line = word
            if len(lines) == 4:
                break
        else:
            line = nxt
    if line and len(lines) < 4:
        lines.append(line)
    lines = [ln if len(ln) <= 18 else ln[:17] + "…" for ln in lines[:4]]
    top = height * 0.36
    text = "".join(
        f'<text x="40" y="{top + i * 48:.0f}" fill="#fff" font-family="Inter,Helvetica,Arial,sans-serif" font-size="{40 if i == 0 else 34}" font-weight="800">{escape(ln)}</text>'
        for i, ln in enumerate(lines)
    )
    author_line = escape(author if len(author) <= 30 else author[:29] + "…")
    label = "AUDIOBOOK" if square else "BOOK"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">'
        f'<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs>'
        f'<rect width="{width}" height="{height}" fill="url(#g)"/>'
        f'<rect x="20" y="20" width="{width - 40}" height="{height - 40}" rx="12" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="2"/>'
        f'<text x="40" y="80" fill="rgba(255,255,255,.72)" font-family="Inter,Helvetica,Arial,sans-serif" font-size="16" font-weight="800" letter-spacing="3">{label}</text>'
        f'{text}'
        f'<text x="40" y="{height - 56}" fill="rgba(255,255,255,.85)" font-family="Inter,Helvetica,Arial,sans-serif" font-size="22">{author_line}</text>'
        "</svg>"
    )
