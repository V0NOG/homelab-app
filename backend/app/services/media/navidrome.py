"""
Navidrome/Subsonic client using token auth (MD5+salt, never plaintext passwords).
"""
import asyncio
from collections import OrderedDict
import hashlib
import logging
import secrets
import urllib.parse
import time
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Optional

import httpx

from app.config import get_settings
from app.services.music.track_identity import strip_matching_artist_prefix

logger = logging.getLogger("services.navidrome")

_API_VER = "1.16.1"
_CLIENT = "homelab"
_SONG_CACHE_TTL_SECONDS = 60 * 60
_SONG_CACHE: dict[str, dict[str, Any]] = {}
_CATALOG_DIRTY_UNTIL = 0.0
_SONG_INFLIGHT: dict[str, asyncio.Task] = {}
_COVER_CACHE_MAX = 384
_COVER_CACHE: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
_COVER_INFLIGHT: dict[str, asyncio.Task] = {}
_COVER_DISK_TTL_SECONDS = 60 * 60 * 24 * 30
_COVER_DIRTY_UNTIL = 0.0


def _cover_disk_paths(cover_id: str) -> tuple[Path, Path]:
    digest = hashlib.sha256(cover_id.encode("utf-8", errors="ignore")).hexdigest()
    root = get_settings().app_user_data_dir / "cache" / "navidrome-covers-v1"
    return root / f"{digest}.img", root / f"{digest}.mime"


async def _cover_disk_read(cover_id: str) -> tuple[bytes, str] | None:
    def read() -> tuple[bytes, str] | None:
        if time.monotonic() < _COVER_DIRTY_UNTIL:
            return None
        try:
            image_path, mime_path = _cover_disk_paths(cover_id)
            if not image_path.is_file() or time.time() - image_path.stat().st_mtime > _COVER_DISK_TTL_SECONDS:
                return None
            payload = image_path.read_bytes()
            if not payload:
                return None
            content_type = mime_path.read_text(encoding="utf-8").strip() if mime_path.is_file() else "image/jpeg"
            return payload, content_type if content_type.startswith("image/") else "image/jpeg"
        except Exception:
            return None

    return await asyncio.to_thread(read)


async def _cover_disk_write(cover_id: str, result: tuple[bytes, str]) -> None:
    def write() -> None:
        if time.monotonic() < _COVER_DIRTY_UNTIL:
            return
        try:
            image_path, mime_path = _cover_disk_paths(cover_id)
            image_path.parent.mkdir(parents=True, exist_ok=True)
            image_tmp = image_path.with_suffix(".img.tmp")
            mime_tmp = mime_path.with_suffix(".mime.tmp")
            image_tmp.write_bytes(result[0])
            mime_tmp.write_text(result[1], encoding="utf-8")
            image_tmp.replace(image_path)
            mime_tmp.replace(mime_path)
        except Exception as exc:
            logger.debug("Could not persist Navidrome cover %s: %s", cover_id, exc)

    await asyncio.to_thread(write)


def _auth_params(user: Optional[str] = None, password: Optional[str] = None) -> Optional[dict[str, str]]:
    settings = get_settings()
    u = settings.navidrome_user if user is None else user
    p = settings.navidrome_password if password is None else password
    if not u or not p:
        return None
    salt = secrets.token_hex(8)
    token = hashlib.md5((p + salt).encode()).hexdigest()
    return {"u": u, "t": token, "s": salt, "v": _API_VER, "c": _CLIENT, "f": "json"}


def _base() -> str:
    return get_settings().navidrome_url.rstrip("/")


async def _get(path: str, params: Optional[dict] = None,
               user: Optional[str] = None, password: Optional[str] = None,
               timeout: float = 10.0) -> dict:
    auth = _auth_params(user, password)
    if not auth or not _base():
        return {}
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.get(f"{_base()}{path}", params={**auth, **(params or {})})
        if r.status_code >= 400:
            _note_failure(path)
            return {}
        body = r.json().get("subsonic-response", {})
        if not isinstance(body, dict) or body.get("status") != "ok":
            _note_failure(path)
        return body
    except Exception as e:
        logger.debug("Navidrome GET %s failed: %s", path, e)
        _note_failure(path)
        return {}


# Callers that must not mistake "Navidrome did not answer" for "no match"
# (keeping owned songs out of recommendations) watch failures with
# track_failures(); every other caller keeps the forgiving {} result.
_FAILURES: ContextVar[Optional[list]] = ContextVar("navidrome_failures", default=None)


def _note_failure(path: str) -> None:
    bucket = _FAILURES.get()
    if bucket is not None:
        bucket.append(path)


def track_failures() -> tuple[list, Any]:
    bucket: list = []
    return bucket, _FAILURES.set(bucket)


def stop_tracking_failures(token: Any) -> None:
    _FAILURES.reset(token)


async def _get_raw(path: str, params: Optional[dict] = None,
                   user: Optional[str] = None, password: Optional[str] = None,
                   timeout: float = 10.0) -> httpx.Response | None:
    auth = _auth_params(user, password)
    if not auth or not _base():
        return None
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False, follow_redirects=True) as client:
            r = await client.get(f"{_base()}{path}", params={**auth, **(params or {})})
        if r.status_code >= 400:
            return None
        return r
    except Exception as e:
        logger.debug("Navidrome raw GET %s failed: %s", path, e)
        return None


_PERSONAL_ACCESS: dict[tuple[str, str], float] = {}


async def has_personal_library(user: str, password: str) -> bool:
    if not user or not password:
        return False
    key = (user.casefold(), hashlib.sha256(password.encode()).hexdigest())
    now = time.monotonic()
    if _PERSONAL_ACCESS.get(key, 0) > now:
        return True
    payload = await _get("/rest/getMusicFolders.view", user=user, password=password)
    folders = _as_list((payload.get("musicFolders") or {}).get("musicFolder"))
    expected = "Atrium - " + user.lower()
    ok = payload.get("status") == "ok" and len(folders) == 1 and isinstance(folders[0], dict) and folders[0].get("name") == expected
    if ok:
        if len(_PERSONAL_ACCESS) >= 128:
            _PERSONAL_ACCESS.clear()
        _PERSONAL_ACCESS[key] = now + 20
    return ok


async def viewer_credentials(claims: dict) -> tuple[str | None, str | None]:
    from app.auth.navidrome_store import get_credentials, linked_elsewhere
    identity = str(claims.get("jellyfin_id") or "")
    credentials = get_credentials(identity) if identity else None
    scoped = bool(getattr(get_settings(), "music_private_root", None))
    if credentials and (not scoped or (
        not linked_elsewhere(identity, credentials[0]) and await has_personal_library(*credentials)
    )):
        return credentials
    if not scoped and claims.get("role") == "admin":
        return None, None
    # Explicit empty credentials prevent falling through to the service account.
    return "", ""


async def track_lyrics(track_id: str, user: str | None, password: str | None) -> dict:
    return await _get("/rest/getLyricsBySongId.view", {"id": track_id}, user=user, password=password, timeout=2)


async def start_scan() -> bool:
    resp = await _get("/rest/startScan.view")
    if resp.get("status") != "ok":
        settings = get_settings()
        user = getattr(settings, "navidrome_admin_username", "")
        password = getattr(settings, "navidrome_admin_password", "")
        if user and password:
            resp = await _get("/rest/startScan.view", user=user, password=password)
    ok = resp.get("status") == "ok"
    if ok:
        mark_catalog_changed()
    return ok


def mark_catalog_changed(window_seconds: float = 45.0) -> None:
    """A scan was requested, so the cached song catalogue is out of date.

    Navidrome indexes new files a few seconds after the scan starts, so any
    catalogue cached before the window ends is treated as stale too. Without
    this, a freshly downloaded song stayed hidden for up to an hour.
    """
    global _CATALOG_DIRTY_UNTIL
    _SONG_CACHE.clear()
    _CATALOG_DIRTY_UNTIL = max(_CATALOG_DIRTY_UNTIL, time.time() + window_seconds)


def invalidate_cover_cache() -> None:
    """Drop display caches after embedded artwork/tags have been repaired."""
    global _COVER_DIRTY_UNTIL
    _COVER_DIRTY_UNTIL = time.monotonic() + 45
    _COVER_CACHE.clear()
    _COVER_META.clear()
    for task in list(_COVER_INFLIGHT.values()):
        task.cancel()
    _COVER_INFLIGHT.clear()
    root = get_settings().app_user_data_dir / "cache" / "navidrome-covers-v1"
    if root.is_dir():
        for path in root.iterdir():
            if path.is_file() and path.suffix in {".img", ".mime", ".tmp"}:
                path.unlink(missing_ok=True)
    mark_catalog_changed()


async def recently_added(limit: int = 20,
                          user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/getAlbumList2.view", {"type": "newest", "size": str(limit)},
                       user=user, password=password)
    albums = (resp.get("albumList2") or {}).get("album") or []
    if isinstance(albums, dict):
        albums = [albums]
    return albums


# Bumped when the cover endpoint starts returning different images for the
# same Navidrome cover id, so browsers drop their week-long cached copies.
COVER_REV = "3"


def cover_url(cover_id: str) -> str:
    return f"/api/v1/navidrome/cover/{urllib.parse.quote(cover_id)}?r={COVER_REV}"


def _cache_key(user: Optional[str]) -> str:
    return "service" if user is None else "user:" + user.casefold()


def _song_public(song: dict[str, Any]) -> dict[str, Any]:
    # A song ID is not necessarily a valid Subsonic cover-art ID. Treating it
    # as one made the UI believe artwork existed and prevented its metadata
    # fallback from running for albums without embedded covers.
    cover_id = str(song.get("coverArt") or song.get("albumId") or "")
    artist = str(song.get("artist") or song.get("artistName") or "")
    title = str(song.get("title") or song.get("name") or "")
    return {
        "id": str(song.get("id") or ""),
        "type": "track",
        "title": strip_matching_artist_prefix(title, artist),
        "artist": artist,
        "albumArtist": str(song.get("albumArtist") or ""),
        "album": str(song.get("album") or ""),
        "artistId": str(song.get("artistId") or ""),
        "albumId": str(song.get("albumId") or ""),
        "coverArt": cover_id,
        "coverUrl": cover_url(cover_id) if cover_id else "",
        "duration": song.get("duration") or 0,
        "track": song.get("track") or 0,
        "disc": song.get("discNumber") or song.get("disc") or 0,
        "year": song.get("year") or "",
        "genre": song.get("genre") or "",
        "suffix": song.get("suffix") or "",
        "path": song.get("path") or "",
        "created": song.get("created") or "",
        "starred": song.get("starred") or "",
        "played": song.get("played") or "",
        "playCount": song.get("playCount") or 0,
        "libraryStatus": "in_library",
        "source": "navidrome",
    }


def _as_list(value: Any) -> list[Any]:
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return [value]
    return []


def _playlist_public(playlist: dict[str, Any], include_tracks: bool = False) -> dict[str, Any]:
    entries = [_song_public(song) for song in _as_list(playlist.get("entry")) if isinstance(song, dict)]
    cover_ids = list(dict.fromkeys(
        str(entry.get("coverArt") or entry.get("albumId") or "").strip()
        for entry in entries
        if str(entry.get("coverArt") or entry.get("albumId") or "").strip()
    ))[:4]
    cover_id = str(
        playlist.get("coverArt")
        or (cover_ids[0] if cover_ids else "")
        or ""
    )
    row = {
        "id": str(playlist.get("id") or ""),
        "name": str(playlist.get("name") or playlist.get("title") or ""),
        "comment": str(playlist.get("comment") or ""),
        "owner": str(playlist.get("owner") or ""),
        "public": bool(playlist.get("public") or False),
        "songCount": int(playlist.get("songCount") or len(entries) or 0),
        "duration": int(playlist.get("duration") or sum(int(entry.get("duration") or 0) for entry in entries) or 0),
        "created": playlist.get("created") or "",
        "changed": playlist.get("changed") or "",
        "coverArt": cover_id,
        "coverUrl": cover_url(cover_id) if cover_id else "",
        "coverArts": cover_ids,
        "coverUrls": [cover_url(value) for value in cover_ids],
        "tracks": entries if include_tracks else [],
        "tracksLoaded": include_tracks,
    }
    return row


async def _songs_from_search(limit: int, user: Optional[str], password: Optional[str]) -> list[dict[str, Any]]:
    songs: list[dict[str, Any]] = []
    page_size = 500
    offset = 0
    while len(songs) < limit:
        resp = await _get(
            "/rest/search3.view",
            {
                "query": "",
                "songCount": str(min(page_size, limit - len(songs))),
                "songOffset": str(offset),
                "albumCount": "0",
                "artistCount": "0",
            },
            user=user,
            password=password,
            timeout=20.0,
        )
        page = (resp.get("searchResult3") or {}).get("song") or []
        if isinstance(page, dict):
            page = [page]
        if not page:
            break
        songs.extend([s for s in page if isinstance(s, dict)])
        if len(page) < page_size:
            break
        offset += len(page)
    return songs


async def _songs_from_indexes(limit: int, user: Optional[str], password: Optional[str]) -> list[dict[str, Any]]:
    resp = await _get("/rest/getIndexes.view", {}, user=user, password=password, timeout=20.0)
    indexes = (resp.get("indexes") or {}).get("index") or []
    if isinstance(indexes, dict):
        indexes = [indexes]
    artists: list[dict[str, Any]] = []
    for index in indexes:
        rows = (index or {}).get("artist") or []
        if isinstance(rows, dict):
            rows = [rows]
        artists.extend([row for row in rows if isinstance(row, dict)])

    songs: list[dict[str, Any]] = []
    for artist in artists:
        if len(songs) >= limit:
            break
        artist_id = str(artist.get("id") or "")
        if not artist_id:
            continue
        artist_resp = await _get("/rest/getArtist.view", {"id": artist_id}, user=user, password=password, timeout=20.0)
        albums = (artist_resp.get("artist") or {}).get("album") or []
        if isinstance(albums, dict):
            albums = [albums]
        for album in albums:
            if len(songs) >= limit:
                break
            album_id = str((album or {}).get("id") or "")
            if not album_id:
                continue
            album_resp = await _get("/rest/getAlbum.view", {"id": album_id}, user=user, password=password, timeout=20.0)
            page = (album_resp.get("album") or {}).get("song") or []
            if isinstance(page, dict):
                page = [page]
            songs.extend([s for s in page if isinstance(s, dict)])
    return songs[:limit]


async def _load_song_catalog(key: str, user: Optional[str], password: Optional[str]) -> dict[str, Any]:
    # A full Navidrome catalog is small enough to fetch once and slice for all
    # clients. This prevents Discover (160 rows) and Library (2,000 rows) from
    # launching competing cold scans during the same page startup.
    fetch_limit = 5000
    raw = await _songs_from_search(fetch_limit, user, password)
    source = "search"
    if not raw:
        raw = await _songs_from_indexes(fetch_limit, user, password)
        source = "indexes"

    seen: set[str] = set()
    rows: list[dict[str, Any]] = []
    for song in raw:
        public = _song_public(song)
        key_id = public.get("id") or "|".join([public.get("artist", ""), public.get("album", ""), public.get("title", "")])
        if not key_id or key_id in seen:
            continue
        seen.add(key_id)
        rows.append(public)
    rows.sort(key=lambda item: (str(item.get("artist") or "").lower(), str(item.get("album") or "").lower(), int(item.get("disc") or 0), int(item.get("track") or 0), str(item.get("title") or "").lower()))
    payload = {"ts": time.time(), "items": rows, "partial": len(raw) >= fetch_limit, "source": source}
    _SONG_CACHE[key] = payload
    return payload


async def songs(limit: int = 1000, *,
                refresh: bool = False,
                user: Optional[str] = None,
                password: Optional[str] = None) -> dict[str, Any]:
    if user == "":
        return {"items": [], "total": 0, "cached": False, "partial": False}
    limit = max(1, min(int(limit or 1000), 5000))
    key = _cache_key(user)
    now = time.time()
    cached = _SONG_CACHE.get(key)
    cached_rows = (cached or {}).get("items") or []
    cached_is_large_enough = len(cached_rows) >= limit or not bool((cached or {}).get("partial"))
    if (
        not refresh
        and cached
        and now - float(cached.get("ts") or 0) < _SONG_CACHE_TTL_SECONDS
        and float(cached.get("ts") or 0) >= _CATALOG_DIRTY_UNTIL
        and cached_is_large_enough
    ):
        rows = cached.get("items") or []
        return {
            "items": rows[:limit],
            "cached": True,
            "cachedAt": cached.get("ts"),
            "total": len(rows),
            "partial": bool(cached.get("partial")),
        }

    # Discover needs playable rows immediately, not a complete 5,000-song
    # catalogue scan. Navidrome can return a random preview in one request;
    # opening Library later upgrades this partial cache to the full catalogue.
    if not refresh and limit <= 240 and not cached_rows:
        preview_raw = await random_songs(size=min(limit, 240), user=user, password=password)
        preview_rows = [_song_public(song) for song in preview_raw if isinstance(song, dict)]
        preview_rows = [row for row in preview_rows if row.get("id")]
        if preview_rows:
            _SONG_CACHE[key] = {
                "ts": now,
                "items": preview_rows,
                "partial": True,
                "source": "random-preview",
            }
            return {
                "items": preview_rows,
                "cached": False,
                "cachedAt": now,
                "total": len(preview_rows),
                "partial": True,
                "source": "random-preview",
                "ttlSeconds": _SONG_CACHE_TTL_SECONDS,
            }

    task = _SONG_INFLIGHT.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_load_song_catalog(key, user, password))
        _SONG_INFLIGHT[key] = task
    try:
        payload = await asyncio.shield(task)
    finally:
        if _SONG_INFLIGHT.get(key) is task:
            _SONG_INFLIGHT.pop(key, None)
    rows = payload.get("items") or []
    return {
        "items": rows[:limit],
        "cached": False,
        "cachedAt": payload.get("ts"),
        "total": len(rows),
        "partial": bool(payload["partial"]),
        "source": payload.get("source") or "search",
        "ttlSeconds": _SONG_CACHE_TTL_SECONDS,
    }


async def _load_cover_art(cover_id: str, user: Optional[str], password: Optional[str]) -> tuple[bytes, str] | None:
    key = f"{_cache_key(user)}:{cover_id}"
    disk = await _cover_disk_read(key)
    if disk:
        _COVER_CACHE[key] = disk
        _COVER_CACHE.move_to_end(key)
        while len(_COVER_CACHE) > _COVER_CACHE_MAX:
            _COVER_CACHE.popitem(last=False)
        return disk
    # The song grid never needs multi-megabyte source artwork. Asking
    # Subsonic for a bounded image makes the first paint dramatically cheaper
    # on phones while retaining enough resolution for the expanded player.
    response = await _get_raw(
        "/rest/getCoverArt.view",
        {"id": cover_id, "size": "360"},
        user=user,
        password=password,
        timeout=15.0,
    )
    if not response or not response.content:
        return None
    content_type = (response.headers.get("content-type") or "").split(";", 1)[0]
    if not content_type.startswith("image/"):
        return None
    result = (response.content, content_type)
    await _cover_disk_write(key, result)
    if time.monotonic() >= _COVER_DIRTY_UNTIL:
        _COVER_CACHE[key] = result
        _COVER_CACHE.move_to_end(key)
    while len(_COVER_CACHE) > _COVER_CACHE_MAX:
        _COVER_CACHE.popitem(last=False)
    return result


async def cover_art(cover_id: str, *, user: Optional[str] = None, password: Optional[str] = None) -> tuple[bytes, str] | None:
    cover_id = (cover_id or "").strip()
    if not cover_id or user == "":
        return None
    key = f"{_cache_key(user)}:{cover_id}"
    cached = _COVER_CACHE.get(key)
    if cached and time.monotonic() >= _COVER_DIRTY_UNTIL:
        _COVER_CACHE.move_to_end(key)
        return cached
    task = _COVER_INFLIGHT.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_load_cover_art(cover_id, user, password))
        _COVER_INFLIGHT[key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if task.done() and _COVER_INFLIGHT.get(key) is task:
            _COVER_INFLIGHT.pop(key, None)


_COVER_META: OrderedDict[str, tuple[float, Optional[dict[str, str]]]] = OrderedDict()
_COVER_META_TTL = 60 * 60 * 6


def _cover_kind_and_id(cover_id: str) -> tuple[str, str]:
    """Navidrome cover ids look like "al-<albumId>_<hex>" / "mf-<songId>_<hex>".
    Older code also passes a bare album id."""
    cover_id = str(cover_id or "").strip()
    kind, _, rest = cover_id.partition("-")
    if kind in ("al", "mf", "ar", "pl") and rest:
        return kind, rest.split("_", 1)[0]
    return "", cover_id.split("_", 1)[0]


async def cover_metadata(cover_id: str, *, user: Optional[str] = None,
                         password: Optional[str] = None) -> Optional[dict[str, str]]:
    """{artist, title, album} for a song or album cover id, used to look up
    the correct album art. None for artist/playlist covers or unknown ids."""
    now = time.time()
    key = f"{_cache_key(user)}:{cover_id}"
    hit = _COVER_META.get(key)
    if hit and now - hit[0] < _COVER_META_TTL and time.monotonic() >= _COVER_DIRTY_UNTIL:
        return hit[1]
    kind, item_id = _cover_kind_and_id(cover_id)
    meta: Optional[dict[str, str]] = None
    if item_id and kind in ("mf", ""):
        resp = await _get("/rest/getSong.view", {"id": item_id}, user=user, password=password, timeout=5.0)
        song = resp.get("song") if resp.get("status") == "ok" else None
        if isinstance(song, dict):
            meta = {
                "artist": str(song.get("artist") or song.get("displayArtist") or ""),
                "title": str(song.get("title") or ""),
                "album": str(song.get("album") or ""),
            }
    if meta is None and item_id and kind in ("al", ""):
        resp = await _get("/rest/getAlbum.view", {"id": item_id}, user=user, password=password, timeout=5.0)
        album = resp.get("album") if resp.get("status") == "ok" else None
        if isinstance(album, dict):
            tracks = [t for t in _as_list(album.get("song")) if isinstance(t, dict)]
            meta = {
                "artist": str(album.get("artist") or album.get("displayArtist") or ""),
                "title": "",
                "album": str(album.get("name") or album.get("title") or ""),
            }
            # A one-song "album" is usually a loose download tagged with a
            # playlist or compilation name; use the song to find its album.
            if len(tracks) == 1:
                meta["title"] = str(tracks[0].get("title") or "")
                meta["artist"] = str(tracks[0].get("artist") or meta["artist"])
    if time.monotonic() < _COVER_DIRTY_UNTIL or not _should_cache_meta(meta, kind):
        return meta
    _COVER_META[key] = (now, meta)
    _COVER_META.move_to_end(key)
    while len(_COVER_META) > 2000:
        _COVER_META.popitem(last=False)
    return meta


def _should_cache_meta(meta: Optional[dict[str, str]], kind: str) -> bool:
    # Remember artist/playlist ids (never looked up) and found items; don't
    # remember a failed lookup, which may just be Navidrome restarting.
    return meta is not None or kind in ("ar", "pl")


async def random_songs(size: int = 40,
                       user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/getRandomSongs.view", {"size": str(max(1, min(size, 240)))},
                      user=user, password=password)
    songs = (resp.get("randomSongs") or {}).get("song") or []
    if isinstance(songs, dict):
        songs = [songs]
    return songs


async def starred_tracks(limit: int = 50,
                         user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/getStarred2.view", {}, user=user, password=password)
    songs = (resp.get("starred2") or {}).get("song") or []
    if isinstance(songs, dict):
        songs = [songs]
    return songs[:max(1, min(limit, 100))]


async def set_song_starred(song_id: str, starred: bool, *, user: str, password: str) -> bool:
    """Set the current Navidrome account's song star using Subsonic."""
    method = "/rest/star.view" if starred else "/rest/unstar.view"
    response = await _get(method, {"id": song_id}, user=user, password=password)
    return response.get("status") == "ok"


async def top_songs(artist: str, count: int = 20,
                    user: Optional[str] = None, password: Optional[str] = None) -> list:
    artist = (artist or "").strip()
    if not artist:
        return []
    resp = await _get("/rest/getTopSongs.view",
                      {"artist": artist, "count": str(max(1, min(count, 50)))},
                      user=user, password=password)
    songs = (resp.get("topSongs") or {}).get("song") or []
    if isinstance(songs, dict):
        songs = [songs]
    return songs


async def now_playing() -> list:
    # This is used in the home dashboard. A stalled music server must not
    # hold up the rest of the application for the generic 10-second timeout.
    resp = await _get("/rest/getNowPlaying.view", timeout=1.5)
    entries = (resp.get("nowPlaying") or {}).get("entry") or []
    if isinstance(entries, dict):
        entries = [entries]
    return entries


async def create_playlist(name: str, user: Optional[str] = None, password: Optional[str] = None) -> Optional[str]:
    """Create a new playlist and return its ID."""
    resp = await _get("/rest/createPlaylist.view", {"name": name}, user=user, password=password)
    pl = resp.get("playlist") or {}
    return pl.get("id")


async def playlists(user: Optional[str] = None, password: Optional[str] = None) -> list[dict[str, Any]]:
    resp = await _get("/rest/getPlaylists.view", {}, user=user, password=password)
    rows = _as_list((resp.get("playlists") or {}).get("playlist"))
    payload = [_playlist_public(row, include_tracks=False) for row in rows if isinstance(row, dict)]

    # Subsonic's playlist list usually omits entries, while Navidrome's UI
    # builds its familiar four-cover tile from the first distinct albums.
    # Fetch details concurrently so clients can render the same mosaic and use
    # every playlist immediately.  Older code discarded these already-fetched
    # entries and made the browser request the selected playlist a second time.
    semaphore = asyncio.Semaphore(6)

    async def with_covers(item: dict[str, Any]) -> dict[str, Any]:
        if not item.get("id"):
            return item
        async with semaphore:
            detail = await playlist_detail(str(item["id"]), user=user, password=password)
        if not detail:
            return item
        return {
            **item,
            "coverArt": detail.get("coverArt") or item.get("coverArt") or "",
            "coverUrl": detail.get("coverUrl") or item.get("coverUrl") or "",
            "coverArts": detail.get("coverArts") or [],
            "coverUrls": detail.get("coverUrls") or [],
            "songCount": len(detail.get("tracks") or []),
            "duration": detail.get("duration") or item.get("duration") or 0,
            "tracks": detail.get("tracks") or [],
            "tracksLoaded": True,
        }

    if payload:
        payload = list(await asyncio.gather(*(with_covers(item) for item in payload)))
    payload.sort(key=lambda item: str(item.get("name") or "").lower())
    return payload


async def playlist_summaries(user: Optional[str] = None, password: Optional[str] = None) -> list[dict[str, Any]]:
    """Return the cheap Navidrome playlist list without loading every track."""
    resp = await _get("/rest/getPlaylists.view", {}, user=user, password=password)
    rows = _as_list((resp.get("playlists") or {}).get("playlist"))
    payload = [_playlist_public(row, include_tracks=False) for row in rows if isinstance(row, dict)]
    payload.sort(key=lambda item: str(item.get("name") or "").lower())
    return payload


async def playlist_detail(playlist_id: str, user: Optional[str] = None, password: Optional[str] = None) -> dict[str, Any] | None:
    playlist_id = str(playlist_id or "").strip()
    if not playlist_id:
        return None
    resp = await _get("/rest/getPlaylist.view", {"id": playlist_id}, user=user, password=password)
    playlist = resp.get("playlist") or {}
    if not isinstance(playlist, dict) or not playlist.get("id"):
        return None
    return _playlist_public(playlist, include_tracks=True)


class NavidromeUnavailable(Exception):
    """Navidrome gave no Subsonic response (down, unreachable or credentials missing)."""


async def album_detail(album_id: str, user: Optional[str] = None, password: Optional[str] = None) -> dict[str, Any] | None:
    """One album with its tracks, shaped like playlist detail. None when it does not exist."""
    album_id = str(album_id or "").strip()
    if not album_id:
        return None
    resp = await _get("/rest/getAlbum.view", {"id": album_id}, user=user, password=password)
    if not resp:
        raise NavidromeUnavailable()
    album = resp.get("album") or {}
    if resp.get("status") != "ok" or not isinstance(album, dict) or not album.get("id"):
        return None
    tracks = [_song_public(song) for song in _as_list(album.get("song")) if isinstance(song, dict)]
    cover_id = str(album.get("coverArt") or "")
    return {
        "id": str(album.get("id")),
        "name": str(album.get("name") or album.get("title") or ""),
        "artist": str(album.get("artist") or ""),
        "artistId": str(album.get("artistId") or ""),
        "year": album.get("year") or "",
        "genre": album.get("genre") or "",
        "songCount": int(album.get("songCount") or len(tracks) or 0),
        "duration": int(album.get("duration") or 0),
        "created": album.get("created") or "",
        "starred": album.get("starred") or "",
        "playCount": album.get("playCount") or 0,
        "comment": str(album.get("comment") or ""),
        "coverArt": cover_id,
        "coverUrl": cover_url(cover_id) if cover_id else "",
        "tracks": tracks,
    }


async def add_tracks_to_playlist(playlist_id: str, track_ids: list[str],
                                  user: Optional[str] = None, password: Optional[str] = None) -> bool:
    auth = _auth_params(user, password)
    if not auth or not _base():
        return False
    params = {**auth, "playlistId": playlist_id}
    for sid in track_ids:
        params_with_song = {**params, "songIdToAdd": sid}
        try:
            async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
                await client.get(f"{_base()}/rest/updatePlaylist.view", params=params_with_song)
        except Exception:
            pass
    return True


async def update_playlist(
    playlist_id: str,
    *,
    name: Optional[str] = None,
    add_track_ids: Optional[list[str]] = None,
    remove_indexes: Optional[list[int]] = None,
    public: Optional[bool] = None,
    user: Optional[str] = None,
    password: Optional[str] = None,
) -> bool:
    auth = _auth_params(user, password)
    if not auth or not _base():
        return False
    playlist_id = str(playlist_id or "").strip()
    if not playlist_id:
        return False
    params: list[tuple[str, str]] = list(auth.items())
    params.append(("playlistId", playlist_id))
    if name is not None:
        params.append(("name", str(name).strip()))
    if public is not None:
        params.append(("public", "true" if public else "false"))
    for sid in add_track_ids or []:
        sid = str(sid or "").strip()
        if sid:
            params.append(("songIdToAdd", sid))
    for index in sorted({int(i) for i in (remove_indexes or []) if str(i).strip() != ""}, reverse=True):
        params.append(("songIndexToRemove", str(max(0, index))))
    try:
        async with httpx.AsyncClient(timeout=12.0, trust_env=False) as client:
            response = await client.get(f"{_base()}/rest/updatePlaylist.view", params=params)
        if response.status_code >= 400:
            return False
        payload = response.json().get("subsonic-response", {})
        return payload.get("status") == "ok"
    except Exception as e:
        logger.debug("Navidrome update playlist failed: %s", e)
        return False


async def delete_playlist(playlist_id: str, user: Optional[str] = None, password: Optional[str] = None) -> bool:
    playlist_id = str(playlist_id or "").strip()
    if not playlist_id:
        return False
    auth = _auth_params(user, password)
    if not auth or not _base():
        return False
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            response = await client.get(f"{_base()}/rest/deletePlaylist.view", params={**auth, "id": playlist_id})
        if response.status_code >= 400:
            return False
        payload = response.json().get("subsonic-response", {})
        return payload.get("status") == "ok"
    except Exception as e:
        logger.debug("Navidrome delete playlist failed: %s", e)
        return False


async def stream_track(track_id: str, *, user: Optional[str] = None, password: Optional[str] = None) -> tuple[bytes, str] | None:
    track_id = str(track_id or "").strip()
    if not track_id:
        return None
    response = await _get_raw("/rest/stream.view", {"id": track_id}, user=user, password=password, timeout=20.0)
    if not response or not response.content:
        return None
    content_type = (response.headers.get("content-type") or "audio/mpeg").split(";", 1)[0]
    return response.content, content_type


async def open_track_stream(
    track_id: str,
    *,
    range_header: str = "",
    user: Optional[str] = None,
    password: Optional[str] = None,
) -> tuple[httpx.AsyncClient, httpx.Response] | None:
    """Open a Navidrome audio response without buffering the track in memory."""
    track_id = str(track_id or "").strip()
    auth = _auth_params(user, password)
    if not track_id or not auth or not _base():
        return None
    headers = {"Range": range_header} if range_header else {}
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0),
        trust_env=False,
        follow_redirects=True,
    )
    try:
        request = client.build_request(
            "GET",
            f"{_base()}/rest/stream.view",
            # Raw avoids an unnecessary ffmpeg/transcode startup for every
            # library click. Range requests still pass straight through.
            params={**auth, "id": track_id, "format": "raw", "estimateContentLength": "true"},
            headers=headers,
        )
        response = await client.send(request, stream=True)
        content_type = response.headers.get("content-type", "")
        if response.status_code >= 400 or "json" in content_type or "xml" in content_type:
            await response.aclose()
            await client.aclose()
            return None
        return client, response
    except Exception as e:
        logger.debug("Navidrome stream open failed: %s", e)
        await client.aclose()
        return None


async def search_tracks(query: str, song_count: int = 100,
                         user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/search3.view",
                      {"query": query, "songCount": str(song_count), "albumCount": "0", "artistCount": "0"},
                      user=user, password=password)
    songs = (resp.get("searchResult3") or {}).get("song") or []
    return songs if isinstance(songs, list) else [songs]
