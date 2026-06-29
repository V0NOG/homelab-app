"""
Navidrome/Subsonic client using token auth (MD5+salt, never plaintext passwords).
"""
import hashlib
import logging
import secrets
import urllib.parse
from typing import Any, Optional

import httpx

from app.config import get_settings

logger = logging.getLogger("services.navidrome")

_API_VER = "1.16.1"
_CLIENT = "homelab"


def _auth_params(user: Optional[str] = None, password: Optional[str] = None) -> Optional[dict[str, str]]:
    settings = get_settings()
    u = user or settings.navidrome_user
    p = password or settings.navidrome_password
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
            return {}
        return r.json().get("subsonic-response", {})
    except Exception as e:
        logger.debug("Navidrome GET %s failed: %s", path, e)
        return {}


async def start_scan() -> bool:
    resp = await _get("/rest/startScan.view")
    return resp.get("status") == "ok"


async def recently_added(limit: int = 20,
                          user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/getAlbumList2.view", {"type": "newest", "size": str(limit)},
                       user=user, password=password)
    albums = (resp.get("albumList2") or {}).get("album") or []
    if isinstance(albums, dict):
        albums = [albums]
    return albums


async def random_songs(size: int = 40,
                       user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/getRandomSongs.view", {"size": str(max(1, min(size, 100)))},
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


async def search_tracks(query: str, song_count: int = 100,
                         user: Optional[str] = None, password: Optional[str] = None) -> list:
    resp = await _get("/rest/search3.view",
                      {"query": query, "songCount": str(song_count), "albumCount": "0", "artistCount": "0"},
                      user=user, password=password)
    songs = (resp.get("searchResult3") or {}).get("song") or []
    return songs if isinstance(songs, list) else [songs]
