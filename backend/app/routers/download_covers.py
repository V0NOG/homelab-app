"""Cover art for rows on the Downloads page (movies, TV, music, video, books).

Each row's <img> points here. The rules from PR #98 apply: an image request
never waits on outside lookups for more than ~1.5 s. Known art is served or
redirected at once; a first-time lookup keeps running in the background and is
cached for a browser retry. Pending requests are never cached as missing.
When nothing is known the answer is a quick 404 and the page keeps its icon tile.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlencode, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import RedirectResponse, Response

from app.config import get_settings
from app.routers.books import _require_cover_auth
from app.services.media import tmdb
from app.services.torrent import queue as dl_queue

logger = logging.getLogger("routers.download_covers")
router = APIRouter()

# How long a cover request waits for a first-time lookup.
_LOOKUP_WAIT = 1.5
_MISS_TTL = 6 * 3600
_MISS_HEADERS = {"Cache-Control": "private, max-age=300"}

_POSTER_HOSTS = re.compile(r"(^|\.)(image\.tmdb\.org|media-amazon\.com|thetvdb\.com|ytimg\.com)$", re.I)
_BOOK_CATEGORIES = {"book", "books", "ebook", "ebooks", "audiobook", "audiobooks"}
_TV_CATEGORIES = {"tv", "anime", "series", "shows"}
_YT_ID = re.compile(r"(?:[?&]v=|youtu\.be/|/shorts/|/embed/)([A-Za-z0-9_-]{6,15})")

_memo: dict[str, dict[str, Any]] = {}
_memo_loaded = False
_inflight: dict[str, asyncio.Task] = {}
_sem = asyncio.Semaphore(3)


# ── poster cache (qid/title -> TMDB poster URL) ─────────────────────────

def _cache_file() -> Path:
    return Path(get_settings().app_user_data_dir) / "cache" / "download-covers.json"


def _load_memo() -> None:
    global _memo_loaded
    if _memo_loaded:
        return
    _memo_loaded = True
    try:
        data = json.loads(_cache_file().read_text(encoding="utf-8"))
        if isinstance(data, dict):
            _memo.update({k: v for k, v in data.items() if isinstance(v, dict)})
    except Exception:
        pass


def _save_memo() -> None:
    fp = _cache_file()
    try:
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps(_memo), encoding="utf-8")
        tmp.replace(fp)
    except Exception as exc:  # pragma: no cover - disk full / read-only
        logger.debug("download cover cache write failed: %s", exc)


def _memo_get(key: str) -> Optional[str]:
    """Poster URL, "" for a remembered miss, None if unknown."""
    _load_memo()
    hit = _memo.get(key)
    if not hit:
        return None
    url = str(hit.get("url") or "")
    if url:
        return url
    return "" if time.time() - float(hit.get("ts") or 0) < _MISS_TTL else None


def _img_dir() -> Path:
    return Path(get_settings().app_user_data_dir) / "cache" / "download-covers"


def _img_path(url: str) -> Path:
    return _img_dir() / (hashlib.sha256(url.encode("utf-8", "ignore")).hexdigest()[:32] + ".img")


def _read_img(url: str) -> Optional[tuple[bytes, str]]:
    fp = _img_path(url)
    try:
        data = fp.read_bytes()
    except OSError:
        return None
    mime = "image/png" if data[:4] == b"\x89PNG" else ("image/webp" if data[8:12] == b"WEBP" else "image/jpeg")
    return data, mime


def _write_img(url: str, data: bytes) -> None:
    fp = _img_path(url)
    try:
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp = fp.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(fp)
    except OSError as exc:  # pragma: no cover
        logger.debug("download cover image write failed: %s", exc)


async def _fetch_img(url: str) -> Optional[tuple[bytes, str]]:
    """Poster bytes, cached on disk. Served from PiMedia itself because the
    service worker may only fetch same-origin (connect-src 'self'), so a
    redirect to image.tmdb.org would fail inside it."""
    cached = await asyncio.to_thread(_read_img, url)
    if cached:
        return cached
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            r = await client.get(url)
    except Exception:
        return None
    mime = r.headers.get("content-type", "").split(";")[0].strip()
    if r.status_code != 200 or not mime.startswith("image/") or len(r.content) < 1500:
        return None
    await asyncio.to_thread(_write_img, url, r.content)
    return r.content, mime


def sharp_poster(url: str) -> str:
    """TMDB poster at w500 (sharp on 2x screens, still light)."""
    return re.sub(r"(image\.tmdb\.org/t/p/)(w\d+|original)/", r"\1w500/", url or "")


def _safe_poster(url: str) -> str:
    url = str(url or "").strip()
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return ""
    if not url.startswith("https://") or not _POSTER_HOSTS.search(host):
        return ""
    return sharp_poster(url)


# ── release name -> title / year ─────────────────────────────────────────

def parse_release(name: str) -> tuple[str, Optional[int]]:
    """'The.Matrix.1999.1080p.BluRay.x264-GRP' -> ('The Matrix', 1999)."""
    from app.routers.torrents import _clean_title

    raw = str(name or "")
    year = None
    m = re.search(r"(?<!\d)(19[2-9]\d|20[0-4]\d)(?!\d)", raw)
    if m:
        year = int(m.group(1))
    title = _clean_title(raw)
    if year:
        # Cut "Title 1999 ..." left over when the year was not in brackets.
        title = re.split(rf"\s+{year}\b", title, maxsplit=1)[0]
    title = re.sub(r"\s+(?:19|20)\d{2}$", "", title).strip()
    return title or raw.strip(), year


def _pick(rows: list[dict], title: str, year: Optional[int]) -> str:
    def norm(s: str) -> str:
        return re.sub(r"[^a-z0-9]+", "", (s or "").lower())

    want = norm(title)
    best = None
    for row in rows:
        if not row.get("poster_path"):
            continue
        name = row.get("title") or row.get("name") or ""
        date = str(row.get("release_date") or row.get("first_air_date") or "")
        score = 0
        if norm(name) == want or norm(row.get("original_title") or row.get("original_name") or "") == want:
            score += 2
        if year and date[:4].isdigit() and abs(int(date[:4]) - year) <= 1:
            score += 1
        if best is None or score > best[0]:
            best = (score, row)
    return tmdb.poster_url(best[1]["poster_path"], "w500") if best else ""


async def _tmdb_poster(title: str, year: Optional[int], kind: str) -> str:
    async with _sem:
        if kind == "tv":
            rows, _ = await tmdb.search_tv(title)
        elif kind == "movie":
            rows, _ = await tmdb.search_movie(title, year)
            if not rows:
                rows, _ = await tmdb.search_tv(title)
        else:
            rows, _ = await tmdb.search_multi(title, limit=8)
    return _pick(rows or [], title, year)


def _task(key: str, make) -> asyncio.Task:
    """One background job per key; later requests share it."""
    task = _inflight.get(key)
    if task and not task.done():
        return task
    task = asyncio.create_task(make())
    _inflight[key] = task
    task.add_done_callback(lambda t, k=key: _inflight.pop(k, None) if _inflight.get(k) is t else None)
    return task


async def _poster_for(key: str, title: str, year: Optional[int], kind: str) -> Optional[tuple[bytes, str]]:
    url = _memo_get(key)
    if url is None:
        try:
            url = await _tmdb_poster(title, year, kind)
        except Exception as exc:
            logger.debug("download poster lookup failed %r: %s", title, exc)
            url = ""
        _memo[key] = {"url": url, "ts": time.time(), "title": title}
        await asyncio.to_thread(_save_memo)
    return await _fetch_img(url) if url else None


async def _wait(task: asyncio.Task) -> Optional[tuple[bytes, str]]:
    try:
        return await asyncio.wait_for(asyncio.shield(task), timeout=_LOOKUP_WAIT)
    except Exception:
        return None


def _image(result: Optional[tuple[bytes, str]], cache: bool = True) -> Response:
    if not result:
        return _none()
    data, mime = result
    headers = {"Cache-Control": "private, max-age=604800"} if cache else {"Cache-Control": "no-store", "X-PiMedia-Art-Pending": "1"}
    return Response(content=data, media_type=mime, headers=headers)


def _none() -> Response:
    # Short-lived, and the service worker never stores non-OK answers.
    return Response(status_code=404, headers=dict(_MISS_HEADERS))


async def _torrent_image(task: asyncio.Task) -> Response:
    try:
        return _image(await asyncio.wait_for(asyncio.shield(task), timeout=_LOOKUP_WAIT))
    except asyncio.TimeoutError:
        return Response(status_code=404, headers={"Cache-Control": "no-store"})
    except Exception:
        return _none()


def youtube_id(url: str) -> str:
    m = _YT_ID.search(str(url or ""))
    return m.group(1) if m else ""


def _yt_thumb(vid: str) -> str:
    return f"https://i.ytimg.com/vi/{quote(vid)}/hqdefault.jpg"


# ── kinds ────────────────────────────────────────────────────────────────

async def _torrent_cover(qid: str) -> Response:
    entry = dl_queue.get_item(qid, include_history=True) if qid else None
    if not entry:
        return _none()
    category = str(entry.get("category") or "").lower()
    title = str(entry.get("media_title") or "").strip()
    cover = str(entry.get("media_cover_url") or "").strip()
    name = str(entry.get("title") or entry.get("display_title") or entry.get("transmission_name") or "")
    if category in _BOOK_CATEGORIES:
        # Books and audiobooks use the sharp catalogue cover endpoint
        # (same origin, so the redirect is fine for the service worker).
        params = {
            "title": title or parse_release(name)[0],
            "author": str(entry.get("media_author") or ""),
            "kind": "audiobook" if "audio" in category else "book",
            "hint": cover if cover.startswith("http") else "",
        }
        return RedirectResponse("/api/v1/books/catalog-cover?" + urlencode(params), status_code=307,
                                headers={"Cache-Control": "private, max-age=86400"})
    safe = _safe_poster(cover)
    if safe:
        return await _torrent_image(_task("img:" + safe, lambda: _fetch_img(safe)))
    key = f"q:{qid}"
    if _memo_get(key) == "":
        return _none()
    parsed, year = parse_release(name)
    if title:
        parsed = title
    if str(entry.get("media_year") or "")[:4].isdigit():
        year = int(str(entry.get("media_year"))[:4])
    if not parsed:
        return _none()
    tv = category in _TV_CATEGORIES or entry.get("requested_season") or re.search(r"\bS\d{1,2}(E\d{1,3})?\b|\bseasons?\s*\d", name, re.I)
    kind = "tv" if tv else ("movie" if category in {"movies", "movie"} else "")
    return await _torrent_image(_task(key, lambda: _poster_for(key, parsed, year, kind)))


def _split_song(title: str, artist: str) -> tuple[str, str]:
    title = re.sub(r"\.(mp3|flac|m4a|ogg|opus|wav|aac)$", "", str(title or ""), flags=re.I).strip()
    artist = re.sub(r"\s*-\s*Topic$|VEVO$", "", str(artist or ""), flags=re.I).strip()
    if " - " in title and not artist:
        left, right = title.split(" - ", 1)
        artist, title = left.strip(), right.strip()
    # Drop YouTube noise: "(Official Video)", "[Lyrics]".
    title = re.sub(r"\s*[\[(][^\])]*(official|video|lyric|audio|visuali[sz]er|hd|4k|remaster)[^\])]*[\])]", "", title, flags=re.I).strip()
    return title, artist


async def _music_cover(title: str, artist: str, album: str, url: str) -> Response:
    from app.services.music import hires_art

    song, by = _split_song(title, artist)
    pending = False
    if by and (song or album):
        result = await hires_art.album_art(by, song, album, "small", wait=1.0)
        if result:
            return _image(result)
        pending = hires_art.is_pending(by, song, album)
    vid = youtube_id(url)
    if vid:
        # No album cover (yet): the video's own thumbnail. Marked pending
        # while the album lookup runs so the next view can pick it up.
        thumb = _yt_thumb(vid)
        return _image(await _wait(_task("img:" + thumb, lambda: _fetch_img(thumb))), cache=not pending)
    return _none()


def _request_music_cover(request_id: str, claims: dict) -> tuple[bytes, str] | None:
    from app.routers.music import request_audio_path
    from app.services.music.duplicates import _cover_blob

    try:
        binary = request_audio_path(request_id, claims)
    except HTTPException:
        return None
    data, _source = _cover_blob(binary, allow_sidecar=False)
    if len(data) > 8 * 1024 * 1024:
        return None
    if data.startswith(b"\xff\xd8\xff"):
        return data, "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data, "image/png"
    return None


@router.get("/cover")
async def download_cover(
    req: Request,
    kind: str = Query("torrent", max_length=12),
    id: str = Query("", max_length=200),
    title: str = Query("", max_length=300),
    artist: str = Query("", max_length=200),
    album: str = Query("", max_length=200),
    url: str = Query("", max_length=2000),
):
    claims = _require_cover_auth(req)
    if kind == "torrent":
        return await _torrent_cover(id.strip())
    if kind == "music":
        if id and (embedded := await asyncio.to_thread(_request_music_cover, id, claims)):
            return _image(embedded)
        return await _music_cover(title, artist, album, url)
    if kind == "video":
        vid = youtube_id(url)
        if not vid:
            return _none()
        thumb = _yt_thumb(vid)
        return _image(await _wait(_task("img:" + thumb, lambda: _fetch_img(thumb))))
    raise HTTPException(status_code=400, detail="Unknown kind")
