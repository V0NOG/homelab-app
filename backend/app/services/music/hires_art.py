"""Large, sharp album art for the expanded music player.

Navidrome serves whatever artwork is embedded in the file, which for
YouTube/Soulseek imports is often a small, blurry thumbnail. The expanded
player shows the cover at ~450px (900px on a Retina screen), so this looks the
song up in public catalogues and returns a large version instead:

  1. iTunes Search (artwork resized to 1200x1200; no key needed).
  2. Deezer search (cover_xl, 1000x1000; no key needed).

Results (and misses) are cached on disk so each song is looked up once.
The router falls back to Navidrome's own full-size cover when nothing matches.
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

import httpx

from app.config import get_settings

logger = logging.getLogger("music.hires_art")

_ITUNES = "https://itunes.apple.com/search"
_DEEZER = "https://api.deezer.com/search"
_HEADERS = {"User-Agent": "PiMedia/1.0"}
_TIMEOUT = 6.0
_HIT_TTL = 60 * 60 * 24 * 90
_MISS_TTL = 60 * 60 * 24 * 3
_MIN_BYTES = 12_000  # anything smaller is a placeholder, not real artwork
_INFLIGHT: dict[str, asyncio.Task] = {}


def _norm(value: Any) -> str:
    text = str(value or "").casefold().replace("&", "and")
    # Drop "(feat. X)", "[Official Video]", "- Remastered 2011" and the like,
    # which differ between catalogues and break matching.
    text = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", text)
    text = re.sub(r"\s-\s.*$", " ", text)
    text = re.sub(r"\b(feat|ft|featuring)\b.*$", " ", text)
    return " ".join(re.sub(r"[^\w\s]", " ", text).split())


def _close(a: str, b: str) -> bool:
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return False
    return a == b or a in b or b in a


def _cache_root() -> Path:
    return Path(get_settings().app_user_data_dir) / "cache" / "music-hires-v1"


def cache_key(artist: str, title: str, album: str) -> str:
    raw = "|".join([_norm(artist), _norm(album), _norm(title)])
    return hashlib.sha256(raw.encode("utf-8", errors="ignore")).hexdigest()


def _read_cache(key: str) -> tuple[bytes, str] | None | bool:
    """(bytes, mime) on a hit, False on a remembered miss, None if unknown."""
    root = _cache_root()
    img, meta = root / f"{key}.img", root / f"{key}.json"
    try:
        if not meta.is_file():
            return None
        info = json.loads(meta.read_text(encoding="utf-8"))
        age = time.time() - meta.stat().st_mtime
        if info.get("miss"):
            return False if age < _MISS_TTL else None
        if age > _HIT_TTL or not img.is_file():
            return None
        return img.read_bytes(), str(info.get("mime") or "image/jpeg")
    except Exception:
        return None


def _write_cache(key: str, result: tuple[bytes, str] | None, source: str = "") -> None:
    root = _cache_root()
    try:
        root.mkdir(parents=True, exist_ok=True)
        if result:
            tmp = root / f"{key}.img.tmp"
            tmp.write_bytes(result[0])
            tmp.replace(root / f"{key}.img")
            (root / f"{key}.json").write_text(json.dumps({"mime": result[1], "source": source}), encoding="utf-8")
        else:
            (root / f"{key}.json").write_text(json.dumps({"miss": True}), encoding="utf-8")
    except Exception as exc:  # pragma: no cover - disk full / read-only
        logger.debug("hires art cache write failed: %s", exc)


def pick_itunes(rows: list[dict[str, Any]], artist: str, title: str, album: str) -> str:
    """Best iTunes artwork URL for this song, resized to 1200px, or ''."""
    best = ""
    for row in rows or []:
        art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "")
        if not art or not _close(row.get("artistName"), artist):
            continue
        url = re.sub(r"/\d+x\d+bb\.(jpg|png|webp)$", "/1200x1200bb.jpg", art)
        if url == art:
            url = re.sub(r"\d+x\d+bb", "1200x1200bb", art)
        if album and _close(row.get("collectionName"), album):
            return url
        if title and _close(row.get("trackName"), title):
            best = best or url
    return best


def pick_deezer(rows: list[dict[str, Any]], artist: str, title: str, album: str) -> str:
    best = ""
    for row in rows or []:
        alb = row.get("album") or {}
        art = str(alb.get("cover_xl") or alb.get("cover_big") or "")
        if not art or not _close((row.get("artist") or {}).get("name"), artist):
            continue
        if album and _close(alb.get("title"), album):
            return art
        if title and _close(row.get("title"), title):
            best = best or art
    return best


async def _search(client: httpx.AsyncClient, artist: str, title: str, album: str) -> list[tuple[str, str]]:
    term = " ".join(part for part in [artist, title or album] if part)
    urls: list[tuple[str, str]] = []
    try:
        r = await client.get(_ITUNES, params={"term": term, "media": "music", "entity": "song", "limit": 10})
        if r.status_code == 200:
            url = pick_itunes(r.json().get("results") or [], artist, title, album)
            if url:
                urls.append((url, "itunes"))
    except Exception as exc:
        logger.debug("itunes art lookup failed: %s", exc)
    try:
        q = f'artist:"{artist}" track:"{title}"' if title else f'artist:"{artist}" album:"{album}"'
        r = await client.get(_DEEZER, params={"q": q, "limit": 10})
        if r.status_code == 200:
            url = pick_deezer(r.json().get("data") or [], artist, title, album)
            if url:
                urls.append((url, "deezer"))
    except Exception as exc:
        logger.debug("deezer art lookup failed: %s", exc)
    return urls


async def _load(key: str, artist: str, title: str, album: str) -> tuple[bytes, str] | None:
    async with httpx.AsyncClient(timeout=_TIMEOUT, headers=_HEADERS, follow_redirects=True) as client:
        for url, source in await _search(client, artist, title, album):
            try:
                r = await client.get(url)
            except Exception:
                continue
            mime = r.headers.get("content-type", "").split(";")[0].strip()
            if r.status_code == 200 and mime.startswith("image/") and len(r.content) >= _MIN_BYTES:
                result = (r.content, mime)
                await asyncio.to_thread(_write_cache, key, result, source)
                return result
    await asyncio.to_thread(_write_cache, key, None)
    return None


async def hires_cover(artist: str, title: str = "", album: str = "") -> Optional[tuple[bytes, str]]:
    artist = str(artist or "").strip()
    title = str(title or "").strip()
    album = str(album or "").strip()
    if not artist or not (title or album):
        return None
    key = cache_key(artist, title, album)
    cached = await asyncio.to_thread(_read_cache, key)
    if cached is False:
        return None
    if cached:
        return cached  # type: ignore[return-value]
    task = _INFLIGHT.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_load(key, artist, title, album))
        _INFLIGHT[key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if task.done() and _INFLIGHT.get(key) is task:
            _INFLIGHT.pop(key, None)
