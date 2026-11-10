"""Correct, sharp album art for songs and albums.

Navidrome serves whatever artwork is embedded in the file. For YouTube and
Soulseek imports that is often wrong: a 16:9 video thumbnail, a promo photo,
the cover of a "Hits 2000" compilation, or a tiny scan. The first version of
this module also picked wrong covers itself, because when the tagged album
did not match it took the first catalogue row with the same song title (often
the single or a "best of").

The lookup now works out which album the art should come from:

  1. When the tagged album looks like a real album, find that album by name
     (iTunes, then Deezer, then MusicBrainz + Cover Art Archive), with the
     artist required to match.
  2. Otherwise (no album, a compilation, a promo, or step 1 found nothing),
     find the song's original studio album: iTunes song search, skipping
     singles, EPs, live records and compilations and taking the earliest
     release; then MusicBrainz (official studio albums only); then Deezer.
  3. "Artist - Title" song titles from YouTube channels are split and retried.

Multi-artist tags ("Massive Attack; Horace Andy") match on the main artist.
Each lookup keeps a large (1000-1200px, expanded player) and a 500-600px
(lists, album pages, lock screen) image. Results and misses are cached on
disk so a song is looked up once. Callers fall back to Navidrome's own cover
when nothing matches.
"""
from __future__ import annotations

import asyncio
import contextvars
import hashlib
import html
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
_DEEZER_TRACK = "https://api.deezer.com/search"
_DEEZER_ALBUM = "https://api.deezer.com/search/album"
_MB = "https://musicbrainz.org/ws/2"
_CAA_RG = "https://coverartarchive.org/release-group/{rgid}/front-{size}"
# MusicBrainz asks clients to identify themselves and stay under 1 req/s.
_HEADERS = {"User-Agent": "PiMedia/2.0 (self-hosted music server)"}
_TIMEOUT = 6.0
_HIT_TTL = 60 * 60 * 24 * 90
_MISS_TTL = 60 * 60 * 24 * 3
_MIN_BYTES = 12_000  # anything smaller is a placeholder, not real artwork
_INFLIGHT: dict[str, asyncio.Task] = {}
_MB_LOCK: asyncio.Lock | None = None
_MB_LAST = 0.0
# iTunes Search allows roughly 20 calls a minute per IP; going faster gets
# 403/429s, which used to be saved as "no cover" for days.
_ITUNES_LOCK: asyncio.Lock | None = None
_ITUNES_LAST = 0.0
_ITUNES_GAP = 3.0
# Set when a catalogue call fails (error, 403/429/5xx) during one lookup, so a
# miss caused by an outage or rate limit is retried soon instead of in 3 days.
_LOOKUP_FAILED: contextvars.ContextVar[list | None] = contextvars.ContextVar("art_lookup_failed", default=None)
_SOFT_MISS_TTL = 60 * 15

SIZES = ("large", "small")

# Album names that are not the song's own album.
_COMPILATION_RE = re.compile(
    r"\b(hits?|hottest|greatest|best of|the best|very best|beginner'?s guide|introducing|collection|collected|anthology|essentials?|"
    r"singles|b-?sides|rarities|promos?|sampler|various|compilation|mixtape|playlist|"
    r"now that'?s what|now \d+|top \d+|chart|ministry of sound|soundtrack|ost|"
    r"live at|live in|unplugged|remix(es)?|karaoke|tribute|music from|youtube|"
    r"unknown album|untitled)\b",
    re.I,
)
# iTunes song rows: singles/EPs/live/remix/compilation collections.
_NOT_ALBUM_RE = re.compile(r"\s-\s(single|ep)$|\(live\b|\blive\)|\blive (at|in|from)\b|\bremix(es)?\b|"
                           r"\bkaraoke\b|\btribute\b|\bgreatest hits\b|\bbest of\b|\bcollected\b|"
                           r"\bhits\b|\banthology\b|\bbeginner'?s guide\b|\bvery best\b|\bessential\b|\bcollection\b|\bsingles\b", re.I)
_ARTIST_SPLIT_RE = re.compile(r"\s*(?:;|,|/|\s&\s|\s\+\s|\s(?:feat\.?|ft\.?|featuring|with|x|vs\.?)\s)\s*", re.I)


def _norm(value: Any) -> str:
    text = html.unescape(str(value or "")).casefold().replace("&", "and").replace("’", "'")
    # Drop "(feat. X)", "[Official Video]", "- Remastered 2011" and the like,
    # which differ between catalogues and break matching.
    text = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", text)
    text = re.sub(r"\s-\s.*$", " ", text)
    text = re.sub(r"\b(feat|ft|featuring)\b.*$", " ", text)
    text = text.replace("'", "")
    return " ".join(re.sub(r"[^\w\s]", " ", text).split())


def search_text(value: Any) -> str:
    """Title for a catalogue search: drops "(feat. X)", "[Official Video]",
    "- Remastered" but keeps "&" and the original words. _norm turns "&"
    into "and", and searching for "Coffee and TV" finds nothing."""
    text = html.unescape(str(value or "")).replace("\u2019", "'")
    text = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", text)
    text = re.sub(r"\s-\s.*$", " ", text)
    text = re.sub(r"\b(feat|ft|featuring)\b\.?.*$", " ", text, flags=re.I)
    return " ".join(text.split())


def _close(a: Any, b: Any) -> bool:
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return False
    return a == b or a in b or b in a


def _same(a: Any, b: Any) -> bool:
    """Stricter than _close: equal after normalising ("the" prefix ignored)."""
    a, b = _norm(a), _norm(b)
    strip = lambda s: s[4:] if s.startswith("the ") else s
    return bool(a) and strip(a) == strip(b)


def main_artist(artist: Any) -> str:
    text = str(artist or "").strip()
    parts = [p for p in _ARTIST_SPLIT_RE.split(text) if p and p.strip()]
    return parts[0].strip() if parts else text


def _artist_ok(found: Any, artist: str) -> bool:
    if not found:
        return False
    return _close(found, artist) or _close(main_artist(found), main_artist(artist))


def is_compilation(album: Any) -> bool:
    return bool(_COMPILATION_RE.search(str(album or "")))


def candidates(artist: str, title: str) -> list[tuple[str, str]]:
    """(artist, title) pairs to try. YouTube uploads often put the real
    artist in the title: "The Crystal Method - Busy Child (remaster)"."""
    out = [(main_artist(artist), title)]
    if " - " in title:
        left, right = title.split(" - ", 1)
        if left.strip() and right.strip() and not _close(left, artist):
            out.append((main_artist(left.strip()), right.strip()))
    return [(a, t) for a, t in out if a]


def itunes_sized(url: str, px: int) -> str:
    sized = re.sub(r"/\d+x\d+(bb|cc)?\.(jpg|png|webp)$", f"/{px}x{px}bb.jpg", url)
    if sized == url:
        sized = re.sub(r"\d+x\d+bb", f"{px}x{px}bb", url)
    return sized


def _itunes_urls(row: dict[str, Any]) -> dict[str, str] | None:
    art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "")
    if not art:
        return None
    return {"large": itunes_sized(art, 1200), "small": itunes_sized(art, 600)}


def _deezer_urls(album: dict[str, Any]) -> dict[str, str] | None:
    large = str(album.get("cover_xl") or album.get("cover_big") or "")
    if not large:
        return None
    return {"large": large, "small": str(album.get("cover_big") or large)}


def _caa_urls(rgid: str) -> dict[str, str]:
    return {"large": _CAA_RG.format(rgid=rgid, size=1200), "small": _CAA_RG.format(rgid=rgid, size=500)}


# ── pickers (pure, unit-tested) ──────────────────────────────────────────

def pick_itunes_album(rows: list[dict[str, Any]], artist: str, album: str) -> dict[str, Any] | None:
    best = None
    for row in rows or []:
        if not _artist_ok(row.get("artistName"), artist):
            continue
        name = row.get("collectionName")
        urls = _itunes_urls(row)
        if not urls:
            continue
        if _same(name, album):
            return {**urls, "album": str(name or "")}
        if best is None and _close(name, album) and not _NOT_ALBUM_RE.search(str(name or "")):
            best = {**urls, "album": str(name or "")}
    return best


def pick_itunes_song(rows: list[dict[str, Any]], artist: str, title: str) -> dict[str, Any] | None:
    """The original album for a song: earliest proper album with this track."""
    albums, others = [], []
    for row in rows or []:
        if not _artist_ok(row.get("artistName"), artist) or not _same(row.get("trackName"), title):
            continue
        coll_artist = row.get("collectionArtistName")
        if coll_artist and not _artist_ok(coll_artist, artist):
            continue  # "Various Artists" compilations
        urls = _itunes_urls(row)
        if not urls:
            continue
        name = str(row.get("collectionName") or "")
        entry = (str(row.get("releaseDate") or "9999"), {**urls, "album": name})
        if _NOT_ALBUM_RE.search(name) or is_compilation(name):
            others.append(entry)
        else:
            albums.append(entry)
    pool = albums or [e for e in others if re.search(r"\s-\s(single|ep)$", e[1]["album"], re.I)]
    if not pool:
        return None
    return sorted(pool, key=lambda e: e[0])[0][1]


def pick_itunes(rows: list[dict[str, Any]], artist: str, title: str, album: str) -> str:
    """Large iTunes URL for this song ('' when none). Kept for older callers."""
    hit = None
    if album and not is_compilation(album):
        hit = pick_itunes_album(rows, artist, album)
    hit = hit or pick_itunes_song(rows, artist, title)
    return hit["large"] if hit else ""


def pick_deezer_album(rows: list[dict[str, Any]], artist: str, album: str) -> dict[str, Any] | None:
    for row in rows or []:
        if not _artist_ok((row.get("artist") or {}).get("name"), artist):
            continue
        if _same(row.get("title"), album) and (row.get("record_type") in (None, "", "album", "ep")):
            urls = _deezer_urls(row)
            if urls:
                return {**urls, "album": str(row.get("title") or "")}
    return None


def pick_deezer_song(rows: list[dict[str, Any]], artist: str, title: str) -> dict[str, Any] | None:
    for row in rows or []:
        alb = row.get("album") or {}
        if not _artist_ok((row.get("artist") or {}).get("name"), artist) or not _same(row.get("title"), title):
            continue
        name = str(alb.get("title") or "")
        if is_compilation(name) or _NOT_ALBUM_RE.search(name):
            continue
        urls = _deezer_urls(alb)
        if urls:
            return {**urls, "album": name}
    return None


def pick_deezer(rows: list[dict[str, Any]], artist: str, title: str, album: str) -> str:
    hit = pick_deezer_song(rows, artist, title)
    return hit["large"] if hit else ""


def _rg_is_studio_album(rg: dict[str, Any]) -> bool:
    return (rg.get("primary-type") or "").lower() == "album" and not rg.get("secondary-types")


def pick_mb_recording(recordings: list[dict[str, Any]], artist: str, title: str) -> dict[str, Any] | None:
    """Earliest official studio album (release group) containing the song."""
    found: dict[str, tuple[str, str]] = {}
    for rec in recordings or []:
        credit = " ".join(str(c.get("name") or (c.get("artist") or {}).get("name") or "")
                          for c in rec.get("artist-credit") or [] if isinstance(c, dict))
        if not _artist_ok(credit, artist) or not _same(rec.get("title"), title):
            continue
        for rel in rec.get("releases") or []:
            rg = rel.get("release-group") or {}
            if not rg.get("id") or not _rg_is_studio_album(rg):
                continue
            if (rel.get("status") or "official").lower() != "official":
                continue
            date = str(rel.get("date") or "9999")
            prev = found.get(rg["id"])
            if prev is None or date < prev[0]:
                found[rg["id"]] = (date, str(rg.get("title") or rel.get("title") or ""))
    if not found:
        return None
    rgid, (_, name) = sorted(found.items(), key=lambda kv: kv[1][0])[0]
    return {**_caa_urls(rgid), "album": name}


def pick_mb_release_group(groups: list[dict[str, Any]], artist: str, album: str) -> dict[str, Any] | None:
    for rg in groups or []:
        credit = " ".join(str(c.get("name") or "") for c in rg.get("artist-credit") or [] if isinstance(c, dict))
        if _artist_ok(credit, artist) and _same(rg.get("title"), album) and rg.get("id"):
            return {**_caa_urls(rg["id"]), "album": str(rg.get("title") or "")}
    return None


# ── catalogue calls ──────────────────────────────────────────────────────

def _note_failure() -> None:
    flag = _LOOKUP_FAILED.get()
    if flag is not None:
        flag.append(True)


async def _json(client: httpx.AsyncClient, url: str, params: dict[str, Any]) -> Any:
    global _ITUNES_LOCK, _ITUNES_LAST
    if url == _ITUNES:
        if _ITUNES_LOCK is None:
            _ITUNES_LOCK = asyncio.Lock()
        async with _ITUNES_LOCK:
            wait = _ITUNES_GAP - (time.monotonic() - _ITUNES_LAST)
            if wait > 0:
                await asyncio.sleep(wait)
            try:
                return await _get_json(client, url, params)
            finally:
                _ITUNES_LAST = time.monotonic()
    return await _get_json(client, url, params)


async def _get_json(client: httpx.AsyncClient, url: str, params: dict[str, Any]) -> Any:
    try:
        r = await client.get(url, params=params)
        if r.status_code == 200:
            return r.json()
        if r.status_code != 404:
            _note_failure()
    except Exception as exc:
        _note_failure()
        logger.debug("art lookup %s failed: %s", url, exc)
    return None


async def _mb(client: httpx.AsyncClient, path: str, query: str) -> Any:
    global _MB_LOCK, _MB_LAST
    if _MB_LOCK is None:
        _MB_LOCK = asyncio.Lock()
    async with _MB_LOCK:
        wait = 1.1 - (time.monotonic() - _MB_LAST)
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            return await _json(client, f"{_MB}/{path}", {"query": query, "fmt": "json", "limit": 25})
        finally:
            _MB_LAST = time.monotonic()


def _q(value: str) -> str:
    return '"' + str(value).replace("\\", " ").replace('"', " ") + '"'


async def _find_album(client: httpx.AsyncClient, artist: str, album: str,
                      use_mb: bool = True) -> list[tuple[dict, str]]:
    out: list[tuple[dict, str]] = []
    data = await _json(client, _ITUNES, {"term": f"{artist} {album}", "media": "music", "entity": "album", "limit": 25})
    hit = pick_itunes_album((data or {}).get("results") or [], artist, album)
    if hit:
        out.append((hit, "itunes"))
    data = await _json(client, _DEEZER_ALBUM, {"q": f"artist:{_q(artist)} album:{_q(album)}", "limit": 15})
    hit = pick_deezer_album((data or {}).get("data") or [], artist, album)
    if hit:
        out.append((hit, "deezer"))
    if not out and use_mb:
        data = await _mb(client, "release-group", f"releasegroup:{_q(album)} AND artist:{_q(artist)}")
        hit = pick_mb_release_group((data or {}).get("release-groups") or [], artist, album)
        if hit:
            out.append((hit, "caa"))
    return out


async def _find_song_album(client: httpx.AsyncClient, artist: str, title: str) -> list[tuple[dict, str]]:
    """Covers for the song's original studio album.

    MusicBrainz knows which album a song first came out on (iTunes dates
    reissues and lists best-ofs like "Midlife: A Beginner's Guide to Blur"
    as plain albums), so ask it for the album name first and then get that
    album's sharp art by name. iTunes/Deezer song search are the fallback."""
    out: list[tuple[dict, str]] = []
    data = await _mb(client, "recording",
                     f"recording:{_q(search_text(title))} AND artist:{_q(artist)} AND primarytype:album AND status:official")
    mb_hit = pick_mb_recording((data or {}).get("recordings") or [], artist, title)
    if mb_hit and mb_hit.get("album"):
        out += [(h, s) for h, s in await _find_album(client, artist, mb_hit["album"], use_mb=False)]
        out.append((mb_hit, "caa"))
        return out
    data = await _json(client, _ITUNES, {"term": f"{artist} {search_text(title)}", "media": "music", "entity": "song", "limit": 50})
    hit = pick_itunes_song((data or {}).get("results") or [], artist, title)
    if hit:
        out.append((hit, "itunes"))
    if not out:
        data = await _json(client, _DEEZER_TRACK, {"q": f"artist:{_q(artist)} track:{_q(search_text(title))}", "limit": 25})
        hit = pick_deezer_song((data or {}).get("data") or [], artist, title)
        if hit:
            out.append((hit, "deezer"))
    return out


async def _lookup(client: httpx.AsyncClient, artist: str, title: str, album: str) -> list[tuple[dict, str]]:
    found: list[tuple[dict, str]] = []
    real_album = bool(album) and not is_compilation(album)
    for cand_artist, cand_title in candidates(artist, title or ""):
        if real_album:
            found += await _find_album(client, cand_artist, album)
        if not found and cand_title:
            found += await _find_song_album(client, cand_artist, cand_title)
        if found:
            break
    return found


# ── cache ────────────────────────────────────────────────────────────────

def _cache_root() -> Path:
    return Path(get_settings().app_user_data_dir) / "cache" / "music-art-v4"


def cache_key(artist: str, title: str, album: str) -> str:
    album_part = "" if is_compilation(album) else _norm(album)
    raw = "|".join([_norm(main_artist(artist)), album_part, _norm(title) if not album_part else ""])
    return hashlib.sha256(raw.encode("utf-8", errors="ignore")).hexdigest()


def _read_cache(key: str, size: str) -> tuple[bytes, str] | None | bool:
    """(bytes, mime) on a hit, False on a remembered miss, None if unknown."""
    root = _cache_root()
    img, meta = root / f"{key}.{size}.img", root / f"{key}.json"
    try:
        if not meta.is_file():
            return None
        info = json.loads(meta.read_text(encoding="utf-8"))
        age = time.time() - meta.stat().st_mtime
        if info.get("miss"):
            return False if age < float(info.get("ttl") or _MISS_TTL) else None
        if age > _HIT_TTL or not img.is_file():
            return None
        return img.read_bytes(), str(info.get(f"mime_{size}") or "image/jpeg")
    except Exception:
        return None


def _write_cache(key: str, images: dict[str, tuple[bytes, str]] | None, info: dict[str, Any] | None = None,
                 miss_ttl: float = _MISS_TTL) -> None:
    root = _cache_root()
    try:
        root.mkdir(parents=True, exist_ok=True)
        if images:
            meta = dict(info or {})
            for size, (data, mime) in images.items():
                tmp = root / f"{key}.{size}.img.tmp"
                tmp.write_bytes(data)
                tmp.replace(root / f"{key}.{size}.img")
                meta[f"mime_{size}"] = mime
            (root / f"{key}.json").write_text(json.dumps(meta), encoding="utf-8")
        else:
            (root / f"{key}.json").write_text(json.dumps({"miss": True, "ttl": miss_ttl}), encoding="utf-8")
    except Exception as exc:  # pragma: no cover - disk full / read-only
        logger.debug("album art cache write failed: %s", exc)


async def _download(client: httpx.AsyncClient, url: str, min_bytes: int) -> tuple[bytes, str] | None:
    try:
        r = await client.get(url)
    except Exception:
        return None
    mime = r.headers.get("content-type", "").split(";")[0].strip()
    if r.status_code == 200 and mime.startswith("image/") and len(r.content) >= min_bytes:
        return r.content, mime
    return None


async def _load(key: str, artist: str, title: str, album: str) -> dict[str, tuple[bytes, str]] | None:
    failed: list = []
    _LOOKUP_FAILED.set(failed)  # runs in its own task, so this stays local
    async with httpx.AsyncClient(timeout=_TIMEOUT, headers=_HEADERS, follow_redirects=True) as client:
        for hit, source in await _lookup(client, artist, title, album):
            large = await _download(client, hit["large"], _MIN_BYTES)
            if not large:
                failed.append(True)
                continue
            small = await _download(client, hit["small"], 4_000) if hit.get("small") != hit["large"] else None
            images = {"large": large, "small": small or large}
            await asyncio.to_thread(_write_cache, key, images, {"source": source, "album": hit.get("album", "")})
            return images
    # A real "nothing matched" is remembered for days; a miss caused by a
    # timeout, rate limit or outage is retried after a few minutes.
    await asyncio.to_thread(_write_cache, key, None, None, _SOFT_MISS_TTL if failed else _MISS_TTL)
    return None


async def album_art(artist: str, title: str = "", album: str = "", size: str = "large",
                    wait: Optional[float] = None) -> Optional[tuple[bytes, str]]:
    """Correct cover for this song/album as (bytes, mime), or None.

    `wait` caps how long to wait for a first-time lookup; the lookup keeps
    running in the background and is cached for the next request.
    """
    artist = str(artist or "").strip()
    title = str(title or "").strip()
    album = str(album or "").strip()
    size = size if size in SIZES else "large"
    if not artist or not (title or album):
        return None
    key = cache_key(artist, title, album)
    cached = await asyncio.to_thread(_read_cache, key, size)
    if cached is False:
        return None
    if cached:
        return cached  # type: ignore[return-value]
    task = _INFLIGHT.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_load(key, artist, title, album))
        _INFLIGHT[key] = task
        task.add_done_callback(lambda t, k=key: _INFLIGHT.pop(k, None) if _INFLIGHT.get(k) is t else None)
    try:
        if wait is None:
            images = await asyncio.shield(task)
        else:
            images = await asyncio.wait_for(asyncio.shield(task), timeout=wait)
    except asyncio.TimeoutError:
        return None
    except Exception as exc:
        logger.debug("album art lookup failed: %s", exc)
        return None
    return (images or {}).get(size)


async def hires_cover(artist: str, title: str = "", album: str = "") -> Optional[tuple[bytes, str]]:
    return await album_art(artist, title, album, "large")


def is_pending(artist: str, title: str = "", album: str = "") -> bool:
    """True while a first-time lookup for this song/album is still running."""
    task = _INFLIGHT.get(cache_key(str(artist or "").strip(), str(title or "").strip(), str(album or "").strip()))
    return bool(task and not task.done())
