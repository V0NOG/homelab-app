from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import tempfile
import time
import unicodedata
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import httpx

from app.config import get_settings
from app.services.media import navidrome as nav
from app.services.music import queue as mq, ytdlp
from app.services.music.track_identity import canonicalize

logger = logging.getLogger("music.recommendations")

_VIEWER_REQUESTS: ContextVar[list[dict] | None] = ContextVar("music_discovery_requests", default=None)
_VIEWER_REQUEST_INDEX: ContextVar[dict | None] = ContextVar("music_discovery_request_index", default=None)
_CACHE: dict[str, tuple[float, dict]] = {}
_SEED_CACHE: dict[str, tuple[float, dict]] = {}
_PLAYLIST_CACHE: dict[str, tuple[float, dict]] = {}
_ITEM_CACHE: dict[str, tuple[float, dict[str, dict[str, Any]]]] = {}
_PREVIEW_TASKS: dict[str, asyncio.Task] = {}
_PREVIEW_SEM: asyncio.Semaphore | None = None
_NEGATIVE_STATUSES = {"unavailable", "failed"}
_BAD_VERSION_TERMS = (
    "live", "cover", "karaoke", "reaction", "slowed", "reverb", "sped up",
    "nightcore", "instrumental", "tutorial", "fan made", "fan-made",
    "bass boosted", "extended", "one hour", "1 hour", "full album",
    "compilation", "playlist",
)
_GOOD_VERSION_TERMS = ("official audio", "official video", "provided to youtube", "topic")


class RecommendationProvider(Protocol):
    id: str

    async def get_similar_artists(self, artist: str, limit: int = 8) -> list[dict[str, Any]]: ...
    async def get_similar_tracks(self, artist: str, track: str, limit: int = 8) -> list[dict[str, Any]]: ...
    async def get_recommended_tracks(self, artist: str, limit: int = 8) -> list[dict[str, Any]]: ...
    async def get_recommended_albums(self, artist: str, limit: int = 6) -> list[dict[str, Any]]: ...
    async def get_related_releases(self, artist: str, album: str = "", limit: int = 6) -> list[dict[str, Any]]: ...


@dataclass(frozen=True)
class MatchResult:
    score: float
    confidence: str
    result: dict[str, Any] | None


def _settings():
    return get_settings()


def normalize_text(value: Any) -> str:
    if isinstance(value, dict):
        value = value.get("name") or value.get("title") or value.get("value") or ""
    elif isinstance(value, (list, tuple)):
        value = " ".join(str(v) for v in value if v is not None)
    elif value is not None and not isinstance(value, str):
        value = str(value)
    value = unicodedata.normalize("NFKD", value or "")
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = value.lower().replace("&", " and ")
    value = re.sub(r"\b(feat|ft|featuring)\.?\b", " featuring ", value)
    value = re.sub(r"['`´’]", "", value)
    value = re.sub(r"\((deluxe|remaster(ed)?|explicit|clean|bonus|single|album version)\)", " ", value)
    value = re.sub(r"\[(deluxe|remaster(ed)?|explicit|clean|bonus|single|album version)\]", " ", value)
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def song_key(artist: str, title: str, album: str = "", mbid: str = "") -> str:
    if mbid:
        base = f"mbid:{mbid.strip().lower()}"
    else:
        base = f"{normalize_text(artist)}|{normalize_text(title)}|{normalize_text(album)}"
    return hashlib.blake2s(base.encode("utf-8"), digest_size=12).hexdigest()


def identity_match_text(value: Any, *, title: bool = False) -> str:
    """Aggressive identity text used only to keep owned songs out of discovery.

    Recommendation providers often append edition, remaster, featured-artist,
    or video labels that Navidrome does not retain in the track title.
    """
    text = normalize_text(value)
    if not title:
        return text
    text = re.sub(r"\b(?:featuring|feat|ft)\b.*$", " ", text)
    text = re.sub(
        r"\b(?:official|music|audio|video|lyrics?|visualizer|remaster(?:ed)?|"
        r"deluxe|explicit|clean|bonus|single|album|version|radio|edit|mix|"
        r"live|acoustic|mono|stereo|hd|hq|4k)\b",
        " ",
        text,
    )
    text = re.sub(r"\b(?:19|20)\d{2}\b", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def recommendation_id(user_key: str, item_type: str, artist: str, title: str = "", album: str = "") -> str:
    base = f"{user_key}|{item_type}|{normalize_text(artist)}|{normalize_text(album)}|{normalize_text(title)}"
    return hashlib.blake2s(base.encode("utf-8"), digest_size=12).hexdigest()


def user_key_from_claims(claims: dict[str, Any]) -> str:
    raw = (claims.get("jellyfin_id") or claims.get("sub") or "user").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", raw):
        return raw
    return "id-" + hashlib.sha256(raw.encode()).hexdigest()[:32]


def _data_dir() -> Path:
    path = _settings().app_user_data_dir / "music_recommendations"
    try:
        path.mkdir(parents=True, exist_ok=True)
        return path
    except Exception as e:
        fallback = Path(tempfile.gettempdir()) / "pimedia_music_recommendations"
        fallback.mkdir(parents=True, exist_ok=True)
        logger.warning("recommendation data dir unavailable, using temp cache: %s", e)
        return fallback


def _user_feedback_path(user_key: str) -> Path:
    return _data_dir() / f"{user_key}.feedback.json"


def _user_recommendation_cache_path(user_key: str) -> Path:
    return _data_dir() / f"{user_key}.recommendations.json"


def _listening_path(user_key: str) -> Path:
    return _data_dir() / f"{user_key}.listening.json"


def listening_history(user_key: str) -> list[dict[str, Any]]:
    cutoff = time.time() - 180 * 86400
    return [row for row in _read_json(_listening_path(user_key), [])
            if isinstance(row, dict) and row.get("at", 0) >= cutoff]


def record_listening(user_key: str, title: str, artist: str) -> bool:
    title = " ".join(title.split())[:200]
    artist = " ".join(artist.split())[:160]
    if not title or not artist:
        return False
    now = time.time()
    rows = listening_history(user_key)
    key = song_key(artist, title)
    previous = next((row for row in rows if row["key"] == key), None)
    if previous and now - previous["at"] < 900:
        return False
    record = {"key": key, "title": title, "artist": artist, "at": now, "playCount": 1 + (previous or {}).get("playCount", 0)}
    _write_json(_listening_path(user_key), [record, *(row for row in rows if row["key"] != key)][:100])
    if not any(normalize_text(row["artist"]) == normalize_text(artist) for row in rows):
        _CACHE.pop(user_key, None)
        try:
            _user_recommendation_cache_path(user_key).unlink(missing_ok=True)
        except OSError:
            pass
    return True


def _preview_cache_path() -> Path:
    return _data_dir() / "preview_cache.json"


def _read_json(path: Path, fallback: Any) -> Any:
    try:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return fallback


def _write_json(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(path)
    except Exception as e:
        logger.warning("recommendation persistence write failed for %s: %s", path, e)


def load_feedback(user_key: str) -> list[dict[str, Any]]:
    data = _read_json(_user_feedback_path(user_key), [])
    return data if isinstance(data, list) else []


def record_feedback(user_key: str, recommendation: dict[str, Any], action: str) -> dict[str, Any]:
    if action not in {"more_like_this", "less_like_this", "hidden", "previewed", "added_to_library", "played"}:
        raise ValueError("Unsupported feedback action")
    item = recommendation.get("item") or recommendation
    entry = {
        "userId": user_key,
        "recommendationId": recommendation.get("id") or "",
        "itemType": item.get("type") or recommendation.get("type") or "",
        "artist": ((item.get("artist") or {}).get("name") or recommendation.get("artist") or ""),
        "album": ((item.get("album") or {}).get("name") or recommendation.get("album") or ""),
        "track": ((item.get("track") or {}).get("name") or recommendation.get("title") or ""),
        "action": action,
        "createdAt": time.time(),
    }
    rows = load_feedback(user_key)
    rows.append(entry)
    _write_json(_user_feedback_path(user_key), rows[-1000:])
    _CACHE.pop(user_key, None)
    _ITEM_CACHE.pop(user_key, None)
    try:
        _user_recommendation_cache_path(user_key).unlink(missing_ok=True)
    except Exception:
        pass
    return entry


def invalidate_user_recommendations(user_key: str) -> None:
    _CACHE.pop(user_key, None)
    _ITEM_CACHE.pop(user_key, None)
    for key in list(_PLAYLIST_CACHE):
        if key.startswith(f"{user_key}:playlist:"):
            _PLAYLIST_CACHE.pop(key, None)
    try:
        _user_recommendation_cache_path(user_key).unlink(missing_ok=True)
    except OSError:
        pass


def hidden_ids(user_key: str) -> set[str]:
    return {r.get("recommendationId") for r in load_feedback(user_key) if r.get("action") == "hidden" and r.get("recommendationId")}


def _feedback_score(user_key: str, artist: str, album: str = "", track: str = "") -> float:
    artist_n, album_n, track_n = normalize_text(artist), normalize_text(album), normalize_text(track)
    score = 0.0
    for row in load_feedback(user_key):
        action = row.get("action")
        if action not in {"more_like_this", "less_like_this", "added_to_library", "played"}:
            continue
        same_artist = normalize_text(row.get("artist") or "") == artist_n
        same_album = album_n and normalize_text(row.get("album") or "") == album_n
        same_track = track_n and normalize_text(row.get("track") or "") == track_n
        if not (same_artist or same_album or same_track):
            continue
        # Small weights keep explicit feedback useful without letting one click
        # dominate library affinity from Navidrome.
        if action == "more_like_this":
            score += 3.0 if same_artist else 1.0
        elif action == "added_to_library":
            score += 2.0
        elif action == "played":
            score += 1.0
        elif action == "less_like_this":
            score -= 3.0 if same_artist else 1.0
    return score


def _song_from_nav(song: dict[str, Any], reason: str, user_key: str, section: str) -> dict[str, Any]:
    artist = song.get("artist") or song.get("artistName") or ""
    title = song.get("title") or song.get("name") or ""
    album = song.get("album") or ""
    rid = recommendation_id(user_key, "track", artist, title, album)
    score = 1.0
    try:
        score += min(float(song.get("playCount") or 0), 20.0) * 0.35  # play-count affinity
    except Exception:
        pass
    if song.get("starred"):
        score += 5.0  # starred tracks are the strongest local signal.
    if song.get("created"):
        score += 1.0  # slight freshness bonus for newer library entries.
    score += _feedback_score(user_key, artist, album, title)
    return {
        "id": rid,
        "type": "track",
        "artist": {"id": song.get("artistId") or "", "name": artist},
        "album": {"id": song.get("albumId") or "", "name": album},
        "track": {"id": song.get("id") or "", "name": title, "duration": song.get("duration") or 0},
        "artworkUrl": _cover_url(song.get("coverArt") or song.get("albumId") or ""),
        "reason": reason,
        "recommendationSource": "local",
        "libraryStatus": "in_library",
        "queueStatus": None,
        "score": score,
        "originatingSection": section,
    }


def _album_from_nav(album: dict[str, Any], reason: str, user_key: str, section: str) -> dict[str, Any]:
    artist = album.get("artist") or album.get("artistName") or ""
    name = album.get("name") or album.get("album") or album.get("title") or ""
    rid = recommendation_id(user_key, "album", artist, "", name)
    return {
        "id": rid,
        "type": "album",
        "artist": {"id": album.get("artistId") or "", "name": artist},
        "album": {"id": album.get("id") or "", "name": name},
        "track": {"id": "", "name": "", "duration": 0},
        "artworkUrl": _cover_url(album.get("coverArt") or album.get("id") or ""),
        "reason": reason,
        "recommendationSource": "local",
        "libraryStatus": "in_library",
        "queueStatus": None,
        "score": 2.0 + _feedback_score(user_key, artist, name),
        "originatingSection": section,
    }


def _cover_url(cover_id: str) -> str:
    # The account-scoped cover proxy authenticates using the image cookie.
    # Never expose Subsonic credentials in a recommendation payload.
    return nav.cover_url(str(cover_id)) if cover_id else ""


def _section(title: str, key: str, group: str, items: list[dict[str, Any]]) -> dict[str, Any] | None:
    # Discovery shelves feed the full "Made for you" page, so keep more picks.
    clean = _diverse(items, limit=30 if group == "discover" else 10)
    if not clean:
        return None
    return {"title": title, "key": key, "group": group, "items": [public_item(i) for i in clean]}


def _diverse(items: list[dict[str, Any]], limit: int = 10) -> list[dict[str, Any]]:
    seen: set[str] = set()
    artist_counts: dict[str, int] = {}
    album_counts: dict[str, int] = {}
    out: list[dict[str, Any]] = []
    for item in sorted(items, key=lambda i: float(i.get("score") or 0), reverse=True):
        ident = song_key(
            (item.get("artist") or {}).get("name") or "",
            (item.get("track") or {}).get("name") or "",
            (item.get("album") or {}).get("name") or "",
        )
        if ident in seen:
            continue
        artist_n = normalize_text((item.get("artist") or {}).get("name") or "")
        album_n = normalize_text((item.get("album") or {}).get("name") or "")
        if artist_n and artist_counts.get(artist_n, 0) >= 2:
            continue
        if album_n and album_counts.get(album_n, 0) >= 2:
            continue
        seen.add(ident)
        artist_counts[artist_n] = artist_counts.get(artist_n, 0) + 1
        album_counts[album_n] = album_counts.get(album_n, 0) + 1
        out.append(item)
        if len(out) >= limit:
            break
    return out


def public_item(item: dict[str, Any]) -> dict[str, Any]:
    clone = {k: v for k, v in item.items() if k != "score"}
    try:
        clone["preview"] = preview_state_for_item(clone)
    except Exception as e:
        logger.warning("preview state failed for recommendation %s: %s", clone.get("id"), e)
        clone["preview"] = {"status": "failed", "provider": "youtube"}
    clone["availableActions"] = available_actions(clone)
    try:
        clone["queueStatus"] = queue_status_for_item(clone)
    except Exception as e:
        logger.warning("queue state failed for recommendation %s: %s", clone.get("id"), e)
        clone["queueStatus"] = None
    return clone


def available_actions(item: dict[str, Any]) -> list[str]:
    actions: list[str] = []
    if item.get("libraryStatus") == "in_library":
        actions.insert(0, "play")
        if item.get("type") == "track":
            actions.insert(1, "preview")
        actions.extend(["open_album", "open_artist"])
    else:
        if item.get("type") == "track":
            actions.extend(["preview", "add_track", "choose_download_source"])
        if (item.get("album") or {}).get("name"):
            actions.append("add_album")
    return actions


def _request_song(row: dict[str, Any]) -> dict[str, Any]:
    def name(value: Any) -> str:
        return str(value.get("name") or "") if isinstance(value, dict) else str(value or "")

    metadata = row.get("recommendation") if isinstance(row.get("recommendation"), dict) else {}
    identity = row.get("requestIdentity") if isinstance(row.get("requestIdentity"), dict) else {}
    snapshot = row.get("selectedSnapshot") if isinstance(row.get("selectedSnapshot"), dict) else {}
    artist = name(metadata.get("artist") or snapshot.get("artist") or identity.get("canonical_artist"))
    title = name(metadata.get("track") or snapshot.get("title") or identity.get("canonical_title"))
    if not artist or not title:
        parsed = canonicalize(artist=artist, title=title, raw=name(row.get("requested_name") or row.get("title")))
        artist, title = parsed.get("canonical_artist") or artist, parsed.get("canonical_title") or title
    return {"artist": artist, "title": title, "album": name(metadata.get("album") or snapshot.get("album"))}


def _viewer_requests(claims: dict[str, Any]) -> list[dict[str, Any]]:
    # nav_user in a request is the Atrium username, not the linked Navidrome login.
    owner = str(claims.get("sub") or "").casefold()
    if not owner:
        return []
    rows = []
    for path in (_settings().musicreq_base_dir / "status").glob("*.json"):
        row = _read_json(path, {})
        if isinstance(row, dict) and str(row.get("nav_user") or "").casefold() == owner:
            rows.append({**row, "request_id": row.get("request_id") or path.stem})
    return rows


def _request_state_index(rows: list[dict]) -> dict[tuple[str, str, str], dict]:
    index: dict[tuple[str, str, str], dict] = {}
    completed = {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}
    for row in rows:
        song = _request_song(row)
        artist = identity_match_text(song["artist"])
        title = identity_match_text(song["title"], title=True)
        album = identity_match_text(song["album"], title=True)
        metadata = row.get("recommendation") or {}
        keys = [("track", artist, title)] if artist and title else []
        if artist and album and isinstance(metadata, dict) and metadata.get("requestType") == "album":
            keys.append(("album", artist, album))
        state = {"requestId": row.get("request_id") or "", "status": row.get("status") or "queued",
                 "message": row.get("message") or ""}
        for key in keys:
            previous = index.get(key)
            if previous is None or str(state["status"]).upper() in completed:
                index[key] = state
    return index


def queue_status_for_item(item: dict[str, Any]) -> dict[str, Any] | None:
    artist = identity_match_text((item.get("artist") or {}).get("name") or "")
    album = identity_match_text((item.get("album") or {}).get("name") or "", title=True)
    track = identity_match_text((item.get("track") or {}).get("name") or "", title=True)
    try:
        index = _VIEWER_REQUEST_INDEX.get()
        if index is None:
            rows = _VIEWER_REQUESTS.get()
            if rows is None:
                rows = [_read_json(path, {}) for path in mq._dirs()["status"].glob("*.json")]
            index = _request_state_index(rows)
        # A track must match the recording, not another song on the same album.
        return index.get(("track", artist, track) if track else ("album", artist, album))
    except Exception:
        return None


async def library_match(item: dict[str, Any], user: str | None = None, password: str | None = None) -> dict[str, Any]:
    artist_payload = item.get("artist") or {}
    track_payload = item.get("track") or {}
    album_payload = item.get("album") or {}
    artist = (artist_payload.get("name") if isinstance(artist_payload, dict) else artist_payload) or ""
    track = (track_payload.get("name") if isinstance(track_payload, dict) else track_payload) or item.get("title") or ""
    album = (album_payload.get("name") if isinstance(album_payload, dict) else album_payload) or ""
    if not artist and not track and not album:
        return {"status": "missing"}
    query = f"{artist} {track or album}".strip()
    failures, token = nav.track_failures()
    try:
        songs = await nav.search_tracks(query, song_count=25, user=user, password=password)
    finally:
        nav.stop_tracking_failures(token)
    if failures and not songs:
        # A failed lookup is not proof the song is missing. Report "unknown"
        # so discovery leaves it out instead of recommending an owned song.
        return {"status": "unknown"}
    target_artist = identity_match_text(artist)
    target_track = identity_match_text(track, title=True)
    target_album = identity_match_text(album, title=True)
    album_hits = 0
    for song in songs:
        song_artist = identity_match_text(song.get("artist") or "")
        song_title = identity_match_text(song.get("title") or "", title=True)
        song_album = identity_match_text(song.get("album") or "", title=True)
        artist_matches = not target_artist or not song_artist or song_artist == target_artist or song_artist in target_artist or target_artist in song_artist
        if target_track and song_title == target_track and artist_matches:
            return {"status": "in_library", "trackId": song.get("id"), "albumId": song.get("albumId"), "artistId": song.get("artistId")}
        if target_album and song_album == target_album and artist_matches:
            album_hits += 1
    if item.get("type") == "album" and album_hits:
        return {"status": "partially_in_library", "tracksFound": album_hits}
    return {"status": "missing"}


class NullRecommendationProvider:
    id = "none"

    async def get_similar_artists(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        return []

    async def get_similar_tracks(self, artist: str, track: str, limit: int = 8) -> list[dict[str, Any]]:
        return []

    async def get_recommended_tracks(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        return []

    async def get_recommended_albums(self, artist: str, limit: int = 6) -> list[dict[str, Any]]:
        return []

    async def get_related_releases(self, artist: str, album: str = "", limit: int = 6) -> list[dict[str, Any]]:
        return []


class LastFmRecommendationProvider(NullRecommendationProvider):
    id = "lastfm"

    def __init__(self, api_key: str):
        self.api_key = api_key

    @staticmethod
    def _as_list(value: Any) -> list[dict[str, Any]]:
        if isinstance(value, list):
            return [v for v in value if isinstance(v, dict)]
        if isinstance(value, dict):
            return [value]
        return []

    async def _get(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
                r = await client.get("https://ws.audioscrobbler.com/2.0/", params={
                    "method": method,
                    "api_key": self.api_key,
                    "format": "json",
                    **params,
                })
            return r.json() if r.status_code < 400 else {}
        except Exception as e:
            logger.info("Last.fm recommendation request failed: %s", e)
            return {}

    async def get_similar_artists(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        data = await self._get("artist.getsimilar", {"artist": artist, "limit": str(limit)})
        artists = self._as_list((data.get("similarartists") or {}).get("artist"))
        return [{"artist": a.get("name") or "", "reason": f"Similar to {artist}"} for a in artists if a.get("name")]

    async def get_similar_tracks(self, artist: str, track: str, limit: int = 8) -> list[dict[str, Any]]:
        data = await self._get("track.getsimilar", {"artist": artist, "track": track, "limit": str(limit)})
        tracks = self._as_list((data.get("similartracks") or {}).get("track"))
        out = []
        for t in tracks:
            name = t.get("name") or ""
            artist_payload = t.get("artist") or {}
            t_artist = (artist_payload.get("name") if isinstance(artist_payload, dict) else artist_payload) or artist
            if name and t_artist:
                out.append({"artist": t_artist, "track": name, "reason": f"Similar to {track}"})
        return out

    async def get_recommended_tracks(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        data = await self._get("artist.gettoptracks", {"artist": artist, "limit": str(limit)})
        tracks = self._as_list((data.get("toptracks") or {}).get("track"))
        out = []
        for t in tracks:
            name = t.get("name") or ""
            artist_payload = t.get("artist") or {}
            t_artist = (artist_payload.get("name") if isinstance(artist_payload, dict) else artist_payload) or artist
            if name:
                out.append({"artist": t_artist, "track": name, "reason": f"Because you listen to {artist}"})
        return out

    async def get_recommended_albums(self, artist: str, limit: int = 6) -> list[dict[str, Any]]:
        data = await self._get("artist.gettopalbums", {"artist": artist, "limit": str(limit)})
        albums = self._as_list((data.get("topalbums") or {}).get("album"))
        out = []
        for a in albums:
            artist_payload = a.get("artist") or {}
            album_artist = (artist_payload.get("name") if isinstance(artist_payload, dict) else artist_payload) or artist
            if a.get("name"):
                out.append({"artist": album_artist, "album": a.get("name") or "", "reason": "You may have missed this album"})
        return out


class DeezerRecommendationProvider(NullRecommendationProvider):
    """Keyless discovery provider backed by Deezer's public catalogue API.

    Last.fm needs an API key, and without one the "Made for you" shelf was
    always empty (every library-only pick is filtered out client-side as
    "already owned"). Deezer needs no key, returns artwork, and exposes
    related artists, top tracks and albums, so it is the default whenever
    Last.fm is not configured.
    """

    id = "deezer"
    _BASE = "https://api.deezer.com"
    _ARTIST_IDS: dict[str, tuple[float, int]] = {}

    async def _get(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=6.0, trust_env=False) as client:
                r = await client.get(f"{self._BASE}{path}", params=params or {})
            data = r.json() if r.status_code < 400 else {}
            if isinstance(data, dict) and data.get("error"):
                logger.info("Deezer recommendation request %s returned %s", path, data.get("error"))
                return {}
            return data if isinstance(data, dict) else {}
        except Exception as e:
            logger.info("Deezer recommendation request failed: %s", e)
            return {}

    @staticmethod
    def _rows(data: dict[str, Any]) -> list[dict[str, Any]]:
        rows = data.get("data") if isinstance(data, dict) else None
        return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []

    async def get_trending_tracks(self, limit: int = 20) -> list[dict[str, Any]]:
        rows = self._rows(await self._get('/chart/0/tracks', {'limit': str(limit)}))
        return [{
            'artist': (row.get('artist') or {}).get('name') or '',
            'track': row.get('title') or '',
            'album': (row.get('album') or {}).get('title') or '',
            'artwork': self._cover(row.get('album')),
            'duration': int(row.get('duration') or 0),
        } for row in rows if row.get('title') and isinstance(row.get('artist'), dict)]

    async def _artist_id(self, artist: str) -> int:
        key = normalize_text(artist)
        if not key:
            return 0
        cached = self._ARTIST_IDS.get(key)
        if cached and time.time() - cached[0] < 7 * 24 * 3600:
            return cached[1]
        rows = self._rows(await self._get("/search/artist", {"q": artist, "limit": "5"}))
        best = 0
        for row in rows:
            if normalize_text(row.get("name") or "") == key:
                best = int(row.get("id") or 0)
                break
        if not best and rows:
            best = int(rows[0].get("id") or 0)
        self._ARTIST_IDS[key] = (time.time(), best)
        return best

    @staticmethod
    def _cover(album: Any) -> str:
        if not isinstance(album, dict):
            return ""
        return str(album.get("cover_xl") or album.get("cover_big") or album.get("cover_medium") or "")

    async def get_similar_artists(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        artist_id = await self._artist_id(artist)
        if not artist_id:
            return []
        rows = self._rows(await self._get(f"/artist/{artist_id}/related", {"limit": str(limit)}))
        return [{"artist": r.get("name") or "", "reason": f"Similar to {artist}"} for r in rows if r.get("name")][:limit]

    async def get_similar_tracks(self, artist: str, track: str, limit: int = 8) -> list[dict[str, Any]]:
        # Deezer has no public track-similarity endpoint: take top tracks from
        # the closest related artists instead.
        similar = await self.get_similar_artists(artist, limit=4)
        out: list[dict[str, Any]] = []
        per_artist = max(2, limit // max(1, len(similar)))
        for row in similar:
            for t in await self.get_recommended_tracks(row["artist"], limit=per_artist):
                out.append({**t, "reason": f"Similar to {track}" if track else f"Similar to {artist}"})
            if len(out) >= limit:
                break
        return out[:limit]

    async def get_recommended_tracks(self, artist: str, limit: int = 8) -> list[dict[str, Any]]:
        artist_id = await self._artist_id(artist)
        if not artist_id:
            return []
        rows = self._rows(await self._get(f"/artist/{artist_id}/top", {"limit": str(limit)}))
        out = []
        for t in rows:
            name = t.get("title") or ""
            t_artist = (t.get("artist") or {}).get("name") if isinstance(t.get("artist"), dict) else ""
            album = t.get("album") if isinstance(t.get("album"), dict) else {}
            if name:
                out.append({
                    "artist": t_artist or artist,
                    "track": name,
                    "album": album.get("title") or "",
                    "artwork": self._cover(album),
                    "duration": int(t.get("duration") or 0),
                    "reason": f"Because you listen to {artist}",
                })
        return out[:limit]

    async def get_recommended_albums(self, artist: str, limit: int = 6) -> list[dict[str, Any]]:
        artist_id = await self._artist_id(artist)
        if not artist_id:
            return []
        rows = self._rows(await self._get(f"/artist/{artist_id}/albums", {"limit": str(max(limit * 3, 10))}))
        # Deezer returns singles and EPs too; prefer full albums by fan count.
        albums = [r for r in rows if str(r.get("record_type") or "album").lower() == "album"] or rows
        albums.sort(key=lambda r: int(r.get("fans") or 0), reverse=True)
        out = []
        for a in albums[:limit]:
            if a.get("title"):
                out.append({"artist": artist, "album": a.get("title") or "", "artwork": self._cover(a), "reason": "You may have missed this album"})
        return out


def provider() -> RecommendationProvider:
    settings = _settings()
    configured = (settings.music_recommendation_provider or "").strip().lower()
    if configured in {"none", "off", "disabled"}:
        return NullRecommendationProvider()
    if configured in {"lastfm", "last.fm"} and settings.lastfm_api_key:
        return LastFmRecommendationProvider(settings.lastfm_api_key)
    # Default (and fallback when Last.fm is chosen without a key): Deezer.
    return DeezerRecommendationProvider()


_CACHE_VERSION = 6
# A payload with no discovery picks renders an empty "Made for you" shelf, so
# it is only reused briefly: a transient provider failure must not blank the
# shelf for the whole TTL.
_EMPTY_DISCOVER_TTL_SECONDS = 120


def _has_discover(payload: dict[str, Any]) -> bool:
    return any(s.get("group") == "discover" and s.get("items") for s in payload.get("sections") or [] if isinstance(s, dict))


def _cache_usable(payload: Any) -> bool:
    """Reject payloads cached by an older build or a different provider.

    Before the Deezer provider, every cached payload was library-only; serving
    it after an upgrade left "Made for you" empty until the user pressed
    Refresh.
    """
    if not isinstance(payload, dict) or payload.get("cacheVersion") != _CACHE_VERSION:
        return False
    cached_provider = (payload.get("provider") or {}).get("id")
    return cached_provider == _provider_status().get("id")


def _cache_ttl(payload: Any) -> float:
    ttl = float(_settings().music_recommendations_ttl_seconds)
    if isinstance(payload, dict) and (payload.get("provider") or {}).get("available") and not _has_discover(payload):
        return min(ttl, _EMPTY_DISCOVER_TTL_SECONDS)
    return ttl


async def generate(claims: dict[str, Any], *, refresh: bool = False) -> dict[str, Any]:
    requests = await asyncio.to_thread(_viewer_requests, claims)
    credentials = await nav.viewer_credentials(claims)
    # One disk snapshot per request, shared by all recommendation cards. Context
    # isolation also keeps simultaneous listeners from reading each other's jobs.
    token = _VIEWER_REQUESTS.set(requests)
    index_token = _VIEWER_REQUEST_INDEX.set(_request_state_index(requests))
    try:
        return await _generate_for_viewer(claims, requests, credentials, refresh=refresh)
    finally:
        _VIEWER_REQUEST_INDEX.reset(index_token)
        _VIEWER_REQUESTS.reset(token)


async def _generate_for_viewer(claims: dict[str, Any], requests: list[dict],
                               credentials: tuple, *, refresh: bool = False) -> dict[str, Any]:
    settings = _settings()
    user_key = user_key_from_claims(claims)
    now = time.time()
    scope = hashlib.sha256(json.dumps([credentials[0], bool(getattr(settings, "music_private_root", None)), sorted(
        (str(row.get("request_id")), json.dumps(_request_song(row), sort_keys=True)) for row in requests
        if str(row.get("status") or "").upper() in {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}
    )]).encode()).hexdigest()[:20]
    cached = _CACHE.get(user_key)
    if cached and cached[1].get("discoveryScope") != scope:
        cached = None
    if not refresh and cached and now - cached[0] < _cache_ttl(cached[1]) and _cache_usable(cached[1]):
        payload = await _refresh_discovery_library(refresh_live_payload(cached[1]), credentials)
        remember_payload(user_key, payload)
        schedule_preview_lookups(payload)
        return payload
    if not refresh:
        persisted = _read_json(_user_recommendation_cache_path(user_key), {})
        persisted_at = float(persisted.get("generatedAt") or 0) if isinstance(persisted, dict) else 0
        if persisted_at and now - persisted_at < _cache_ttl(persisted) and persisted.get("sections") and _cache_usable(persisted) and persisted.get("discoveryScope") == scope:
            _CACHE[user_key] = (persisted_at, persisted)
            payload = await _refresh_discovery_library(refresh_live_payload(persisted), credentials)
            remember_payload(user_key, payload)
            schedule_preview_lookups(payload)
            return payload

    if not settings.music_recommendations_enabled:
        return {"enabled": False, "sections": [], "provider": {"id": "disabled", "available": False}}

    nav_user, nav_pass = credentials

    errors: list[dict[str, str]] = []
    async def private_stars():
        return await nav.starred_tracks(100, user=nav_user, password=nav_pass) if nav_user and nav_pass else []

    try:
        random_items, starred, recent_albums = await asyncio.gather(
            nav.random_songs(105, user=nav_user, password=nav_pass),
            private_stars(),
            nav.recently_added(15, user=nav_user, password=nav_pass),
        )
    except Exception as e:
        logger.info("Navidrome recommendations failed: %s", e)
        random_items, starred, recent_albums = [], [], []
        errors.append({"scope": "library", "message": "Navidrome is temporarily unavailable"})

    hidden = hidden_ids(user_key)
    sections: list[dict[str, Any]] = []
    if not (nav_user and nav_pass):
        random_items = [{key: value for key, value in song.items() if key not in {"playCount", "played", "starred"}}
                        for song in random_items]
    listened = listening_history(user_key)
    heard = [song for song in random_items if song.get("playCount") or song.get("starred")]
    fav_artists = _favourite_artists(starred + listened + heard)
    affinity = {normalize_text(artist): len(fav_artists) - index for index, artist in enumerate(fav_artists)}

    recommended = [_song_from_nav(s, _reason_for_song(s, fav_artists), user_key, "recommended") for s in starred[:60] + random_items]
    recommended = [i for i in recommended if i["id"] not in hidden]
    for item in recommended:
        item["score"] = float(item.get("score") or 0) + 12 * affinity.get(normalize_text(item.get("artist") or ""), 0)
    sec = _section("Recommended for You" if fav_artists else "Explore the Library", "recommended_for_you", "library", recommended)
    if sec:
        sections.append(sec)

    rediscover = []
    for s in random_items:
        if not s.get("played") and not s.get("playCount"):
            rediscover.append(_song_from_nav(s, "You have not played this recently", user_key, "rediscover"))
    sec = _section("Rediscover Your Library", "rediscover", "library", [i for i in rediscover if i["id"] not in hidden])
    if sec:
        sections.append(sec)

    recent = [_album_from_nav(a, "Recently added to your library", user_key, "recently_added") for a in recent_albums]
    sec = _section("Recently Added", "recently_added", "library", [i for i in recent if i["id"] not in hidden])
    if sec:
        sections.append(sec)

    downloaded = [_request_song(row) for row in requests if str(row.get("status") or "").upper() in {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}]
    # A shared catalogue is not evidence of this listener's taste. Only a
    # verified private library can supply the weak "downloaded music" fallback.
    owned_sample = random_items if nav_user and nav_pass and getattr(settings, "music_private_root", None) else []
    taste = ([{**row, "_tasteWeight": 4} for row in listened]
             + [{**row, "_tasteWeight": 4} for row in starred]
             + [{**row, "_tasteWeight": 2} for row in downloaded]
             + [{**row, "_tasteWeight": .25} for row in owned_sample])
    discover_artists = _favourite_artists(taste)
    discover_sections = await _discover_missing_sections(user_key, discover_artists, nav_user, nav_pass, _artist_genres(starred + random_items))
    if not listened and not starred:
        for section in discover_sections:
            for item in section.get("items") or []:
                item["reason"] = "Based on music you downloaded"
    for discover_section in discover_sections:
        discover_section["items"] = [i for i in discover_section.get("items") or [] if i["id"] not in hidden]
        if discover_section["items"]:
            sections.append(discover_section)

    picks = [item for section in discover_sections for item in section.get("items") or []
             if item.get("type") == "track" and item.get("id") not in hidden
             and str((item.get("queueStatus") or {}).get("status") or "").upper() not in {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}]
    # Keep the old library shelves for their existing consumers. Discovery gets
    # its own clearly named, diverse song selection ahead of artist/album shelves.
    personal = _section("Recommended for you", "personal_discovery", "discover", picks)
    if personal:
        personal["subtitle"] = "New songs based on your listening, favourites and downloads"
        sections.insert(0, personal)

    payload = {
        "enabled": True,
        "cacheVersion": _CACHE_VERSION,
        "discoveryScope": scope,
        "generatedAt": now,
        "ttlSeconds": settings.music_recommendations_ttl_seconds,
        "provider": _provider_status(),
        "sections": sections,
        "errors": errors,
    }
    _CACHE[user_key] = (now, payload)
    _write_json(_user_recommendation_cache_path(user_key), payload)
    remember_payload(user_key, payload)
    schedule_preview_lookups(payload)
    return payload


async def _refresh_discovery_library(payload: dict[str, Any], credentials: tuple) -> dict[str, Any]:
    """Recheck cached songs against this viewer's current library, never a full scan."""
    if credentials == ("", ""):
        return payload
    candidates = {item["id"]: item for section in payload.get("sections") or []
                  if section.get("group") == "discover" for item in section.get("items") or []
                  if item.get("type") in {"track", "album"}}
    sem = asyncio.Semaphore(4)
    async def missing(item):
        async with sem:
            try:
                result = await library_match(item, user=credentials[0], password=credentials[1])
                return result.get("status") == "missing"
            except Exception:
                return False  # Do not label a song as new when the library check failed.
    checks = await asyncio.gather(*(missing(item) for item in candidates.values()))
    keep = {key for key, allowed in zip(candidates, checks) if allowed}
    return {**payload, "sections": [
        {**section, "items": [item for item in section.get("items") or []
                               if item.get("id") not in candidates or item["id"] in keep]}
        if section.get("group") == "discover" else section for section in payload.get("sections") or []
    ]}


def refresh_live_payload(payload: dict[str, Any]) -> dict[str, Any]:
    clone = {**payload, "sections": []}
    for section in payload.get("sections") or []:
        next_section = {**section, "items": []}
        for item in section.get("items") or []:
            next_item = {**item}
            try:
                next_item["preview"] = preview_state_for_item(next_item)
            except Exception:
                next_item["preview"] = {"status": "failed", "provider": "youtube"}
            try:
                next_item["queueStatus"] = queue_status_for_item(next_item)
            except Exception:
                next_item["queueStatus"] = None
            next_item["availableActions"] = available_actions(next_item)
            next_section["items"].append(next_item)
        clone["sections"].append(next_section)
    return clone


def remember_payload(user_key: str, payload: dict[str, Any]) -> None:
    now = time.time()
    existing_ts, existing = _ITEM_CACHE.get(user_key, (now, {}))
    if now - existing_ts > _settings().music_recommendations_ttl_seconds * 2:
        existing = {}
    for section in payload.get("sections") or []:
        for item in section.get("items") or []:
            rec_id = item.get("id")
            if rec_id:
                existing[rec_id] = item
    _ITEM_CACHE[user_key] = (now, existing)


def _favourite_artists(songs: list[dict[str, Any]]) -> list[str]:
    counts: dict[str, float] = {}
    for song in songs:
        if not isinstance(song, dict):
            continue
        artist = song.get("artist") or ""
        if not artist:
            continue
        try:
            play_count = float(song.get("playCount") or 0)
        except Exception:
            play_count = 0.0
        counts[artist] = counts.get(artist, 0.0) + float(song.get("_tasteWeight", 1)) * (1.0 + min(play_count, 20.0) * 0.1)
        if song.get("starred"):
            counts[artist] += 3.0
    return [a for a, _ in sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:6]]


def _reason_for_song(song: dict[str, Any], fav_artists: list[str]) -> str:
    artist = song.get("artist") or ""
    if artist and normalize_text(artist) in {normalize_text(a) for a in fav_artists[:3]}:
        return f"Because you listen to {artist}"
    if song.get("starred"):
        return "Similar to your favourites"
    return "Library discovery"


def _slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", normalize_text(value)).strip("_")[:36] or "music"


def _artist_genres(songs: list[dict[str, Any]]) -> dict[str, str]:
    genres: dict[str, dict[str, int]] = {}
    for song in songs:
        artist = normalize_text(song.get("artist") or song.get("artistName") or "")
        if not artist:
            continue
        raw = song.get("genre") or song.get("genres") or ""
        if isinstance(raw, list):
            genre = next((str(g.get("name") if isinstance(g, dict) else g).strip() for g in raw if g), "")
        elif isinstance(raw, dict):
            genre = str(raw.get("name") or "").strip()
        else:
            genre = str(raw or "").strip()
        if not genre:
            continue
        bucket = genres.setdefault(artist, {})
        bucket[genre] = bucket.get(genre, 0) + 1
    return {
        artist: sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[0][0]
        for artist, counts in genres.items()
    }


async def _discover_missing_sections(
    user_key: str,
    fav_artists: list[str],
    nav_user: str | None,
    nav_pass: str | None,
    artist_genres: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    grouped = await _discover_missing(user_key, fav_artists, nav_user, nav_pass, artist_genres or {})
    sections: list[dict[str, Any]] = []
    for group in grouped:
        sec = _section(group["title"], group["key"], "discover", group["items"])
        if sec:
            sections.append(sec)
    return sections


async def _discover_missing(
    user_key: str,
    fav_artists: list[str],
    nav_user: str | None,
    nav_pass: str | None,
    artist_genres: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    rec_provider = provider()
    if rec_provider.id == "none":
        return []
    artist_genres = artist_genres or {}
    groups: list[dict[str, Any]] = []
    seen: set[str] = set()
    match_sem = asyncio.Semaphore(6)

    async def missing_item(item: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
        ident = song_key(
            (item.get("artist") or {}).get("name") or "",
            (item.get("track") or {}).get("name") or "",
            (item.get("album") or {}).get("name") or "",
        )
        if ident in seen:
            return None
        status = queue_status_for_item(item)
        if str((status or {}).get("status") or "").upper() in {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}:
            return None
        async with match_sem:
            match = await library_match(item, user=nav_user, password=nav_pass)
        # "Made for you" promises nothing the listener already owns, so an
        # album they have some songs from is left out too.
        if match["status"] == "missing":
            item["libraryStatus"] = match["status"]
            if "tracksFound" in match:
                item["partialAlbum"] = {"tracksFound": match["tracksFound"]}
            return ident, item
        return None

    async def add_missing(items: list[dict[str, Any]], bucket: list[dict[str, Any]]) -> None:
        checked = await asyncio.gather(*(missing_item(item) for item in items), return_exceptions=True)
        for result in checked:
            if not isinstance(result, tuple):
                continue
            ident, item = result
            if ident in seen:
                continue
            seen.add(ident)
            bucket.append(item)

    # Fetch every favourite artist's picks at once: a serial loop made the
    # Music home wait several seconds per artist before painting anything.
    async def artist_picks(artist: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        try:
            tracks, albums = await asyncio.gather(
                rec_provider.get_recommended_tracks(artist, limit=18),
                rec_provider.get_recommended_albums(artist, limit=2),
            )
            return tracks or [], albums or []
        except Exception:
            return [], []

    async def similar_picks(artist: str) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
        try:
            similar = await rec_provider.get_similar_artists(artist, limit=3)
        except Exception:
            return []
        rows = [row for row in similar[:3] if row.get("artist")]
        results = await asyncio.gather(
            *(rec_provider.get_recommended_tracks(row.get("artist") or "", limit=3) for row in rows),
            return_exceptions=True,
        )
        return [(row, res if isinstance(res, list) else []) for row, res in zip(rows, results)]

    top_artists = fav_artists[:8]
    picks, similar_sets = await asyncio.gather(
        asyncio.gather(*(artist_picks(artist) for artist in top_artists)),
        asyncio.gather(*(similar_picks(artist) for artist in fav_artists[:4])),
    )

    for artist, (tracks, albums) in zip(top_artists, picks):
        bucket: list[dict[str, Any]] = []
        candidates = [
            _external_item(user_key, "track", row.get("artist") or artist, row.get("track") or "", "", row.get("reason") or f"Because you listen to {artist}", rec_provider.id, f"discover_{_slug(artist)}", row=row)
            for row in tracks
        ] + [
            _external_item(user_key, "album", row.get("artist") or artist, "", row.get("album") or "", row.get("reason") or "You may have missed this album", rec_provider.id, f"discover_{_slug(artist)}", row=row)
            for row in albums
        ]
        await add_missing(candidates, bucket)
        if bucket:
            genre = artist_genres.get(normalize_text(artist)) or ""
            title = f"{genre} Picks" if genre else f"More Like {artist}"
            groups.append({"title": title, "key": f"discover_{_slug(title)}_{_slug(artist)}", "items": bucket})

    similar_bucket: list[dict[str, Any]] = []
    for artist, rows in zip(fav_artists[:4], similar_sets):
        for row, tracks in rows:
            similar_artist = row.get("artist") or ""
            candidates: list[dict[str, Any]] = []
            for track_row in tracks:
                candidates.append(_external_item(
                    user_key,
                    "track",
                    track_row.get("artist") or similar_artist,
                    track_row.get("track") or "",
                    "",
                    row.get("reason") or f"Similar to {artist}",
                    rec_provider.id,
                    "discover_similar_artists",
                    row=track_row,
                ))
            await add_missing(candidates, similar_bucket)
    if similar_bucket:
        groups.append({"title": "Similar Artists", "key": "discover_similar_artists", "items": similar_bucket})
    return groups


def _external_item(user_key: str, item_type: str, artist: str, track: str, album: str, reason: str, source: str, section: str = "discover_and_add", row: dict[str, Any] | None = None) -> dict[str, Any]:
    rid = recommendation_id(user_key, item_type, artist, track, album)
    row = row or {}
    # Providers like Deezer return the album and cover with each track; keep
    # them so cards show real artwork without a second lookup. The album name
    # stays out of the recommendation id so ids are stable across providers.
    display_album = album or str(row.get("album") or "")
    try:
        duration = int(row.get("duration") or 0)
    except Exception:
        duration = 0
    return {
        "id": rid,
        "type": item_type,
        "artist": {"id": "", "name": artist},
        "album": {"id": "", "name": display_album},
        "track": {"id": "", "name": track, "duration": duration},
        "artworkUrl": str(row.get("artwork") or ""),
        "reason": reason,
        "recommendationSource": source,
        "libraryStatus": "missing",
        "queueStatus": None,
        "score": 4.0 + _feedback_score(user_key, artist, album, track),
        "originatingSection": section,
    }


def _provider_status() -> dict[str, Any]:
    settings = _settings()
    configured = (settings.music_recommendation_provider or "").strip().lower()
    if configured in {"none", "off", "disabled"}:
        return {"id": "none", "available": False, "message": "External discovery is turned off"}
    if configured in {"lastfm", "last.fm"} and settings.lastfm_api_key:
        return {"id": "lastfm", "available": True, "message": ""}
    return {"id": "deezer", "available": True, "message": ""}


async def search_seed_candidates(
    query: str,
    *,
    user: str | None = None,
    password: str | None = None,
    limit: int = 8,
) -> list[dict[str, Any]]:
    query = (query or "").strip()
    if not query:
        return []
    songs = await nav.search_tracks(query, song_count=max(1, min(limit, 12)), user=user, password=password)
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for song in songs:
        artist = song.get("artist") or song.get("artistName") or ""
        track = song.get("title") or song.get("name") or ""
        album = song.get("album") or ""
        if artist:
            artist_key = f"artist:{normalize_text(artist)}"
            if artist_key not in seen:
                seen.add(artist_key)
                out.append({
                    "id": recommendation_id("seed", "artist", artist),
                    "type": "artist",
                    "artist": artist,
                    "track": "",
                    "album": "",
                    "label": artist,
                    "sub": "Artist in your library",
                })
        if artist and track:
            track_key = f"track:{normalize_text(artist)}:{normalize_text(track)}"
            if track_key not in seen:
                seen.add(track_key)
                out.append({
                    "id": song.get("id") or recommendation_id("seed", "track", artist, track, album),
                    "type": "track",
                    "artist": artist,
                    "track": track,
                    "album": album,
                    "label": track,
                    "sub": f"{artist}{' · ' + album if album else ''}",
                })
        if len(out) >= limit:
            break
    if not out:
        out.append({
            "id": recommendation_id("seed", "artist", query),
            "type": "artist",
            "artist": query,
            "track": "",
            "album": "",
            "label": query,
            "sub": "Use as artist seed",
            "manual": True,
        })
    return out[:limit]


async def generate_from_seed(
    claims: dict[str, Any],
    seed: dict[str, Any],
    *,
    refresh: bool = False,
) -> dict[str, Any]:
    settings = _settings()
    user_key = user_key_from_claims(claims)
    seed_type = "track" if (seed.get("type") == "track" and seed.get("track")) else "artist"
    artist = str(seed.get("artist") or "").strip()
    track = str(seed.get("track") or "").strip()
    album = str(seed.get("album") or "").strip()
    if not artist and seed_type == "artist":
        artist = str(seed.get("query") or "").strip()
    if not artist:
        return {"enabled": True, "sections": [], "provider": _provider_status(), "errors": [{"scope": "seed", "message": "Choose an artist or song first"}]}

    cache_key = f"{user_key}:{seed_type}:{song_key(artist, track, album)}"
    now = time.time()
    cached = _SEED_CACHE.get(cache_key)
    if not refresh and cached and now - cached[0] < settings.music_recommendations_ttl_seconds:
        payload = refresh_live_payload(cached[1])
        remember_payload(user_key, payload)
        schedule_preview_lookups(payload)
        return payload

    nav_user, nav_pass = await nav.viewer_credentials(claims)

    rec_provider = provider()
    errors: list[dict[str, str]] = []
    if rec_provider.id == "none":
        errors.append({"scope": "provider", "message": "External discovery provider is not configured"})

    candidates: list[dict[str, Any]] = []
    try:
        if seed_type == "track":
            similar_tracks, similar_artists = await asyncio.gather(
                rec_provider.get_similar_tracks(artist, track, limit=12),
                rec_provider.get_similar_artists(artist, limit=4),
            )
            for row in similar_tracks:
                candidates.append(_external_item(
                    user_key,
                    "track",
                    row.get("artist") or artist,
                    row.get("track") or "",
                    "",
                    row.get("reason") or f"Similar to {track}",
                    rec_provider.id,
                    "seed_track",
                    row=row,
                ))
        else:
            similar_artists = await rec_provider.get_similar_artists(artist, limit=5)
            top_tracks = await rec_provider.get_recommended_tracks(artist, limit=8)
            for row in top_tracks:
                candidates.append(_external_item(
                    user_key,
                    "track",
                    row.get("artist") or artist,
                    row.get("track") or "",
                    "",
                    row.get("reason") or f"Because you like {artist}",
                    rec_provider.id,
                    "seed_artist",
                    row=row,
                ))
        # Similar artists make the seed useful for discovering other artists,
        # not just top tracks from the same artist. Run these in a small batch
        # so a seed search doesn't feel serial/slow on Raspberry Pi.
        similar_rows = [row for row in similar_artists[:4] if row.get("artist")]
        similar_track_sets = await asyncio.gather(
            *(rec_provider.get_recommended_tracks(row.get("artist") or "", limit=4) for row in similar_rows),
            return_exceptions=True,
        )
        for row, tracks_result in zip(similar_rows, similar_track_sets):
            similar_artist = row.get("artist") or ""
            tracks = tracks_result if isinstance(tracks_result, list) else []
            for track_row in tracks[:3]:
                candidates.append(_external_item(
                    user_key,
                    "track",
                    track_row.get("artist") or similar_artist,
                    track_row.get("track") or "",
                    "",
                    row.get("reason") or f"Similar to {artist}",
                    rec_provider.id,
                    "seed_similar_artist",
                    row=track_row,
                ))
    except Exception as e:
        logger.info("seed recommendations failed for %s/%s: %s", artist, track, e)
        errors.append({"scope": "seed", "message": "Could not load similar music right now"})

    candidates = [item for item in candidates if (item.get("track") or {}).get("name")]
    missing = await _filter_missing_items(candidates, user=nav_user, password=nav_pass, limit=16)
    title = f"Songs Like {track}" if seed_type == "track" and track else f"Songs Like {artist}"
    sec = _section(title, f"seed_{_slug(title)}", "discover", missing)
    sections = [sec] if sec else []
    payload = {
        "enabled": True,
        "cacheVersion": _CACHE_VERSION,
        "generatedAt": now,
        "ttlSeconds": settings.music_recommendations_ttl_seconds,
        "provider": _provider_status(),
        "seed": {"type": seed_type, "artist": artist, "track": track, "album": album},
        "sections": sections,
        "errors": errors,
    }
    _SEED_CACHE[cache_key] = (now, payload)
    remember_payload(user_key, payload)
    schedule_preview_lookups(payload)
    return payload


async def generate_radio(
    claims: dict[str, Any],
    seed: dict[str, Any],
    *,
    limit: int = 30,
    refresh: bool = False,
) -> dict[str, Any]:
    """Songs for a "Start radio" station that are NOT in this viewer's library.

    Spotify-style: songs by the seed's artist, then top songs from related
    artists, interleaved so no artist plays twice in a row. Every item passes
    the same live library check as "Made for you", so a radio with the
    library toggled off never plays something the listener already owns.
    """
    settings = _settings()
    user_key = user_key_from_claims(claims)
    artist = str(seed.get("artist") or "").strip()
    track = str(seed.get("title") or seed.get("track") or "").strip()
    album = str(seed.get("album") or "").strip()
    limit = max(1, min(int(limit or 30), 50))
    if not artist:
        return {"sections": [], "items": [], "errors": [{"scope": "seed", "message": "This song has no artist to build a radio from"}]}
    cache_key = f"{user_key}:radio:{song_key(artist, track)}"
    now = time.time()
    cached = _SEED_CACHE.get(cache_key)
    if not refresh and cached and now - cached[0] < settings.music_recommendations_ttl_seconds:
        payload = refresh_live_payload(cached[1])
        payload["items"] = [item for section in payload["sections"] for item in section.get("items") or []]
        remember_payload(user_key, payload)
        schedule_preview_lookups(payload)
        return payload

    nav_user, nav_pass = await nav.viewer_credentials(claims)
    rec_provider = provider()
    errors: list[dict[str, str]] = []
    if rec_provider.id == "none":
        errors.append({"scope": "provider", "message": "External discovery provider is not configured"})
    seed_ident = song_key(artist, track)
    by_artist: list[list[dict[str, Any]]] = []
    try:
        own, related = await asyncio.gather(
            rec_provider.get_recommended_tracks(artist, limit=10),
            rec_provider.get_similar_artists(artist, limit=10),
        )
        related_rows = [row for row in related or [] if row.get("artist")][:10]
        related_sets = await asyncio.gather(
            *(rec_provider.get_recommended_tracks(row["artist"], limit=5) for row in related_rows),
            return_exceptions=True,
        )
        title = track or artist
        by_artist.append([_external_item(user_key, "track", row.get("artist") or artist, row.get("track") or "", "",
                                         f"More from {artist}", rec_provider.id, "radio", row=row) for row in own or []])
        for row, tracks in zip(related_rows, related_sets):
            by_artist.append([_external_item(user_key, "track", t.get("artist") or row["artist"], t.get("track") or "", "",
                                             f"Because you played {title}", rec_provider.id, "radio", row=t)
                              for t in (tracks if isinstance(tracks, list) else [])])
    except Exception as e:
        logger.info("radio recommendations failed for %s/%s: %s", artist, track, e)
        errors.append({"scope": "radio", "message": "Could not find new songs for this radio right now"})

    # Round-robin: seed artist, related 1, related 2, ... then the next song
    # from each. A station that is one artist's top ten is not a radio.
    candidates: list[dict[str, Any]] = []
    depth = max((len(rows) for rows in by_artist), default=0)
    for i in range(depth):
        for rows in by_artist:
            if i < len(rows) and (rows[i].get("track") or {}).get("name"):
                item = rows[i]
                ident = song_key((item.get("artist") or {}).get("name") or "", (item.get("track") or {}).get("name") or "")
                if ident != seed_ident:
                    candidates.append(item)
    missing = await _filter_missing_items(candidates, user=nav_user, password=nav_pass, limit=limit)
    items = [item for item in (public_item(row) for row in missing)
             if str((item.get("queueStatus") or {}).get("status") or "").upper() not in {"DONE", "IMPORTED", "COMPLETE", "COMPLETED"}]
    payload = {
        "enabled": True,
        "cacheVersion": _CACHE_VERSION,
        "generatedAt": now,
        "provider": _provider_status(),
        "seed": {"artist": artist, "track": track, "album": album},
        "sections": [{"title": f"Radio: {track or artist}", "key": "radio", "group": "discover", "items": items}] if items else [],
        "items": items,
        "errors": errors,
    }
    _SEED_CACHE[cache_key] = (now, payload)
    remember_payload(user_key, payload)
    schedule_preview_lookups(payload)
    return payload


async def generate_from_playlist(
    claims: dict[str, Any],
    playlist: dict[str, Any],
    *,
    refresh: bool = False,
) -> dict[str, Any]:
    """Recommend tracks that agree with the playlist's dominant artists/genres.

    Multiple representative tracks vote on each external candidate. A song
    suggested by more than one seed ranks above a one-off similarity, while
    same-genre library tracks make the result useful even without Last.fm.
    """
    settings = _settings()
    user_key = user_key_from_claims(claims)
    playlist_id = str(playlist.get("id") or "")
    playlist_name = str(playlist.get("name") or "Playlist").strip() or "Playlist"
    playlist_tracks = [row for row in (playlist.get("tracks") or []) if isinstance(row, dict)]
    tracks = playlist_tracks
    nav_user, nav_pass = await nav.viewer_credentials(claims)
    if not tracks:
        # A new playlist can start with favourites, then recent listening or a
        # small library sample. These are seeds, never implicitly added.
        favourites = await nav.starred_tracks(12, user=nav_user, password=nav_pass)
        history = listening_history(user_key)[-15:]
        tracks = favourites[:5] or [
            {'artist': row.get('artist'), 'title': row.get('title') or row.get('track')}
            for row in reversed(history) if row.get('artist') and (row.get('title') or row.get('track'))
        ][:5]
        if not tracks:
            tracks = (await nav.random_songs(20, user=nav_user, password=nav_pass))[:5]

    playlist_fingerprint = hashlib.blake2s(
        "|".join(
            str(row.get("id") or f"{row.get('artist', '')}:{row.get('title', '')}") + (':star' if row.get('starred') else '')
            for row in tracks
        ).encode("utf-8"),
        digest_size=8,
    ).hexdigest()
    cache_key = f"{user_key}:playlist:{playlist_id}:{playlist_fingerprint}:{len(load_feedback(user_key))}"
    now = time.time()
    cached = _PLAYLIST_CACHE.get(cache_key)
    if not refresh and cached and now - cached[0] < settings.music_recommendations_ttl_seconds:
        payload = refresh_live_payload(cached[1])
        remember_payload(user_key, payload)
        schedule_preview_lookups(payload)
        return payload

    def text(row: dict[str, Any], *names: str) -> str:
        return str(next((row.get(name) for name in names if row.get(name)), "") or "").strip()

    artist_counts: dict[str, int] = {}
    genre_counts: dict[str, int] = {}
    artist_labels: dict[str, str] = {}
    genre_labels: dict[str, str] = {}
    existing_keys: set[str] = set()
    existing_ids: set[str] = set()
    for row in tracks:
        artist = text(row, "artist", "artistName")
        title = text(row, "title", "name")
        album = text(row, "album")
        genre = text(row, "genre")
        artist_n, genre_n = normalize_text(artist), normalize_text(genre)
        if artist_n:
            artist_counts[artist_n] = artist_counts.get(artist_n, 0) + 1
            artist_labels[artist_n] = artist
        if genre_n:
            genre_counts[genre_n] = genre_counts.get(genre_n, 0) + 1
            genre_labels[genre_n] = genre
        existing_keys.add(song_key(artist, title, album))
        if row.get("id"):
            existing_ids.add(str(row["id"]))

    top_artist_keys = sorted(artist_counts, key=lambda key: artist_counts[key], reverse=True)[:4]
    top_genre_keys = sorted(genre_counts, key=lambda key: genre_counts[key], reverse=True)[:3]
    top_artists = [artist_labels[key] for key in top_artist_keys]
    top_genres = [genre_labels[key] for key in top_genre_keys]

    ranked_seeds = sorted(
        tracks,
        key=lambda row: (
            genre_counts.get(normalize_text(text(row, "genre")), 0) * 4
            + artist_counts.get(normalize_text(text(row, "artist", "artistName")), 0) * 2
            + (2 if row.get("starred") else 0)
        ),
        reverse=True,
    )
    seeds: list[dict[str, Any]] = []
    seed_artists: set[str] = set()
    for row in ranked_seeds:
        artist = text(row, "artist", "artistName")
        title = text(row, "title", "name")
        if not artist or not title:
            continue
        artist_n = normalize_text(artist)
        if artist_n in seed_artists and len(seeds) < min(3, len(ranked_seeds)):
            continue
        seeds.append(row)
        seed_artists.add(artist_n)
        if len(seeds) >= 5:
            break

    errors: list[dict[str, str]] = []
    candidates: dict[str, dict[str, Any]] = {}

    def add_external(row: dict[str, Any], seed_label: str, base_score: float = 4.0) -> dict[str, Any] | None:
        artist = str(row.get("artist") or "").strip()
        title = str(row.get("track") or "").strip()
        if not artist or not title:
            return None
        ident = song_key(artist, title)
        if ident in existing_keys:
            return None
        if ident not in candidates:
            item = _external_item(
                user_key,
                "track",
                artist,
                title,
                "",
                f"Fits {playlist_name} · similar to {seed_label}",
                rec_provider.id,
                f"playlist_{_slug(playlist_name)}",
                row=row,
            )
            item["score"] = base_score
            item["_playlist_votes"] = {normalize_text(seed_label)}
            candidates[ident] = item
            return item
        item = candidates[ident]
        votes = item.setdefault("_playlist_votes", set())
        vote = normalize_text(seed_label)
        if vote not in votes:
            votes.add(vote)
            item["score"] = float(item.get("score") or 0) + 3.0
            item["reason"] = f"Fits {playlist_name} · matched {len(votes)} playlist seeds"
        return item

    rec_provider = provider()
    if not playlist_tracks and not tracks and hasattr(rec_provider, 'get_trending_tracks'):
        for row in await rec_provider.get_trending_tracks(24):
            add_external(row, 'popular right now')
    if rec_provider.id == "none":
        errors.append({"scope": "provider", "message": "External discovery provider is not configured; showing matching songs from your library"})
    else:
        seed_results = await asyncio.gather(
            *(
                rec_provider.get_similar_tracks(
                    text(seed, "artist", "artistName"),
                    text(seed, "title", "name"),
                    limit=8,
                )
                for seed in seeds
            ),
            return_exceptions=True,
        )
        for seed, result in zip(seeds, seed_results):
            if isinstance(result, Exception):
                continue
            seed_label = text(seed, "title", "name")
            for row in result:
                add_external(row, seed_label)

        # Find "bridge" artists shared by the seed songs. This matters most for
        # small playlists: recommendations should capture the space between two
        # songs, rather than returning unrelated neighbours of either one.
        related_limit = 40 if len(seeds) <= 3 else 20
        related_results = await asyncio.gather(
            *(
                rec_provider.get_similar_artists(
                    text(seed, "artist", "artistName"),
                    limit=related_limit,
                )
                for seed in seeds
            ),
            return_exceptions=True,
        )
        related_artists: dict[str, dict[str, Any]] = {}
        for seed, result in zip(seeds, related_results):
            if isinstance(result, Exception):
                continue
            seed_vote = normalize_text(text(seed, "title", "name"))
            for rank, row in enumerate(result):
                label = str(row.get("artist") or "").strip()
                key = normalize_text(label)
                if not key or key in artist_counts:
                    continue
                related = related_artists.setdefault(
                    key,
                    {"artist": label, "votes": set(), "rankScore": 0.0},
                )
                related["votes"].add(seed_vote)
                related["rankScore"] += 1.0 / (rank + 1)
        bridges = sorted(
            related_artists.values(),
            key=lambda row: (len(row["votes"]), row["rankScore"]),
            reverse=True,
        )[:6]
        bridge_results = await asyncio.gather(
            *(rec_provider.get_recommended_tracks(row["artist"], limit=5) for row in bridges),
            return_exceptions=True,
        )
        for bridge, result in zip(bridges, bridge_results):
            if isinstance(result, Exception):
                continue
            vote_count = len(bridge["votes"])
            for row in result:
                item = add_external(
                    row,
                    bridge["artist"],
                    base_score=4.0 + vote_count * 4.0,
                )
                if item and vote_count > 1:
                    item["reason"] = (
                        f"Fits {playlist_name} · {bridge['artist']} connects "
                        f"{vote_count} playlist songs"
                    )

        artist_results = await asyncio.gather(
            *(rec_provider.get_recommended_tracks(artist, limit=5) for artist in top_artists[:3]),
            return_exceptions=True,
        )
        for artist, result in zip(top_artists[:3], artist_results):
            if isinstance(result, Exception):
                continue
            for row in result:
                add_external(row, artist, 3.0 + artist_counts.get(normalize_text(artist), 1))

    try:
        library_pool = await nav.random_songs(220, user=nav_user, password=nav_pass)
    except Exception:
        library_pool = []
        errors.append({"scope": "library", "message": "Could not inspect your library for playlist matches"})

    local_items: list[dict[str, Any]] = []
    for song in library_pool:
        artist = text(song, "artist", "artistName")
        title = text(song, "title", "name")
        album = text(song, "album")
        genre = text(song, "genre")
        ident = song_key(artist, title, album)
        if ident in existing_keys or str(song.get("id") or "") in existing_ids:
            continue
        artist_n, genre_n = normalize_text(artist), normalize_text(genre)
        genre_weight = genre_counts.get(genre_n, 0)
        artist_weight = artist_counts.get(artist_n, 0)
        if top_genre_keys and not genre_weight and not artist_weight:
            continue
        if not top_genre_keys and not artist_weight:
            continue
        reason = (
            f"Matches {top_genres[0]} in {playlist_name}"
            if genre_weight and top_genres
            else f"More {artist} for {playlist_name}"
        )
        item = _song_from_nav(song, reason, user_key, f"playlist_{_slug(playlist_name)}")
        item["score"] = 5.0 + genre_weight * 2.5 + artist_weight * 2.0 + float(item.get("score") or 0)
        local_items.append(item)

    external_items: list[dict[str, Any]] = []
    for item in candidates.values():
        item.pop("_playlist_votes", None)
        item['score'] = float(item.get('score') or 0) + _feedback_score(user_key, item['artist']['name'], (item.get('album') or {}).get('name') or '', item['track']['name'])
        match = await library_match(item, user=nav_user, password=nav_pass)
        if match.get("status") == "in_library" and match.get("trackId") not in existing_ids:
            item["libraryStatus"] = "in_library"
            item["track"]["id"] = match.get("trackId") or ""
            item["album"]["id"] = match.get("albumId") or ""
            item["artist"]["id"] = match.get("artistId") or ""
        elif match.get("status") != "missing":
            continue
        external_items.append(item)

    section = _section(
        f"More for {playlist_name}",
        f"playlist_{_slug(playlist_name)}",
        "playlist",
        local_items + external_items,
    )
    payload = {
        "enabled": True,
        "cacheVersion": _CACHE_VERSION,
        "generatedAt": now,
        "ttlSeconds": settings.music_recommendations_ttl_seconds,
        "provider": _provider_status(),
        "playlist": {
            "id": playlist_id,
            "name": playlist_name,
            "trackCount": len(playlist_tracks),
            "theme": {"artists": top_artists, "genres": top_genres},
        },
        "sections": [section] if section else [],
        "errors": errors,
    }
    _PLAYLIST_CACHE[cache_key] = (now, payload)
    remember_payload(user_key, payload)
    schedule_preview_lookups(payload)
    return payload


async def _filter_missing_items(
    items: list[dict[str, Any]],
    *,
    user: str | None,
    password: str | None,
    limit: int = 16,
) -> list[dict[str, Any]]:
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for item in items:
        ident = song_key(
            (item.get("artist") or {}).get("name") or "",
            (item.get("track") or {}).get("name") or "",
            (item.get("album") or {}).get("name") or "",
        )
        if ident in seen:
            continue
        seen.add(ident)
        unique.append(item)

    sem = asyncio.Semaphore(4)

    async def check(item: dict[str, Any]) -> dict[str, Any] | None:
        async with sem:
            match = await library_match(item, user=user, password=password)
        if match["status"] == "missing":
            return item
        return None

    checked = await asyncio.gather(*(check(item) for item in unique[: max(limit * 2, limit)]), return_exceptions=True)
    out = [item for item in checked if isinstance(item, dict)]
    return out[:limit]


def _preview_cache() -> dict[str, Any]:
    data = _read_json(_preview_cache_path(), {})
    return data if isinstance(data, dict) else {}


def _write_preview_cache(cache: dict[str, Any]) -> None:
    _write_json(_preview_cache_path(), cache)


def preview_state_for_item(item: dict[str, Any]) -> dict[str, Any]:
    if item.get("type") != "track":
        return {"status": "unavailable"}
    artist = (item.get("artist") or {}).get("name") or ""
    track = (item.get("track") or {}).get("name") or ""
    if not artist or not track:
        return {"status": "unavailable"}
    key = song_key(artist, track, (item.get("album") or {}).get("name") or "")
    cache = _preview_cache()
    hit = cache.get(key)
    now = time.time()
    if hit:
        ttl = _settings().music_preview_negative_cache_ttl_seconds if hit.get("status") in _NEGATIVE_STATUSES else _settings().music_preview_cache_ttl_seconds
        if now - float(hit.get("matchedAt") or 0) < ttl:
            state = {k: v for k, v in hit.items() if k != "cacheKey"}
            if state.get("status") == "confirmation_required":
                state["status"] = "available"
            return state
    if key in _PREVIEW_TASKS and not _PREVIEW_TASKS[key].done():
        return {"status": "searching", "provider": "youtube"}
    return {"status": "pending", "provider": "youtube"}


def schedule_preview_lookups(payload: dict[str, Any]) -> None:
    if not _settings().music_preview_auto_search_enabled:
        return
    seen: set[str] = set()
    for section in payload.get("sections") or []:
        for item in section.get("items") or []:
            if item.get("type") != "track":
                continue
            artist = (item.get("artist") or {}).get("name") or ""
            track = (item.get("track") or {}).get("name") or ""
            if not artist or not track:
                continue
            key = song_key(artist, track, (item.get("album") or {}).get("name") or "")
            if key in seen:
                continue
            seen.add(key)
            state = preview_state_for_item(item)
            if state.get("status") in {"pending", "failed"}:
                try:
                    loop = asyncio.get_running_loop()
                    _PREVIEW_TASKS[key] = loop.create_task(lookup_preview(item), name=f"music-preview-{key}")
                except RuntimeError:
                    pass


async def lookup_preview(item: dict[str, Any], *, force: bool = False) -> dict[str, Any]:
    global _PREVIEW_SEM
    settings = _settings()
    if _PREVIEW_SEM is None:
        _PREVIEW_SEM = asyncio.Semaphore(max(1, min(settings.music_preview_search_concurrency, 4)))
    artist = (item.get("artist") or {}).get("name") or ""
    track = (item.get("track") or {}).get("name") or ""
    album = (item.get("album") or {}).get("name") or ""
    key = song_key(artist, track, album)
    if not force:
        state = preview_state_for_item(item)
        if state.get("status") in {"available", "unavailable"}:
            return state
    async with _PREVIEW_SEM:
        try:
            queries = [
                f"{artist} - {track} official audio",
                f"{artist} - {track} {album} official audio" if album else "",
                f"{artist} - {track}",
                f"{artist} {track} topic",
                f"{artist} {track} official video",
            ]
            candidates: list[dict[str, Any]] = []
            seen_candidates: set[str] = set()
            match = MatchResult(-999.0, "low", None)
            for q in [q for q in queries if q]:
                results = await asyncio.wait_for(ytdlp.search(q, limit=4), timeout=12.0)
                for result in results:
                    candidate_key = str(result.get("id") or result.get("url") or result.get("webpage_url") or result.get("title") or "")
                    if candidate_key and candidate_key in seen_candidates:
                        continue
                    if candidate_key:
                        seen_candidates.add(candidate_key)
                    candidates.append(result)
                match = rank_preview_candidates(artist, track, album, int((item.get("track") or {}).get("duration") or 0), candidates)
                if match.confidence == "high":
                    break
            if not match.result:
                state = {"status": "unavailable", "provider": "youtube", "matchedAt": time.time(), "matchConfidence": "low"}
            elif match.confidence == "high":
                state = _preview_payload(match.result, "available", "high", key, manually_confirmed=False)
            elif match.confidence == "medium":
                state = _preview_payload(match.result, "available", "medium", key, manually_confirmed=False)
            else:
                state = {"status": "unavailable", "provider": "youtube", "matchedAt": time.time(), "matchConfidence": "low"}
        except Exception as e:
            logger.info("preview lookup failed for %s - %s: %s", artist, track, e)
            state = {"status": "failed", "provider": "youtube", "matchedAt": time.time(), "matchConfidence": "low"}
        cache = _preview_cache()
        cache[key] = {**state, "cacheKey": key}
        _write_preview_cache(cache)
        return state


def _preview_payload(result: dict[str, Any], status: str, confidence: str, key: str, manually_confirmed: bool) -> dict[str, Any]:
    video_id = mq.extract_youtube_id(result.get("url") or result.get("webpage_url") or "")
    return {
        "status": status,
        "provider": "youtube",
        "providerResultId": result.get("id") or video_id,
        "videoId": video_id,
        "title": result.get("title") or "",
        "channel": result.get("uploader") or result.get("channel") or "",
        "duration": result.get("duration") or 0,
        "thumbnailUrl": result.get("thumbnail") or "",
        "url": result.get("url") or result.get("webpage_url") or "",
        "matchConfidence": confidence,
        "manuallyConfirmed": manually_confirmed,
        "matchedAt": time.time(),
        "lastValidatedAt": time.time(),
    }


def rank_preview_candidates(artist: str, title: str, album: str, expected_duration: int, candidates: list[dict[str, Any]]) -> MatchResult:
    best: tuple[float, dict[str, Any] | None] = (-999.0, None)
    artist_n, title_n, album_n = normalize_text(artist), normalize_text(title), normalize_text(album)
    for c in candidates:
        raw_title = c.get("title") or ""
        candidate_n = normalize_text(raw_title)
        channel_n = normalize_text(c.get("uploader") or c.get("channel") or "")
        if not candidate_n:
            continue
        score = 0.0
        if artist_n and artist_n in candidate_n:
            score += 24
        elif artist_n and artist_n in channel_n:
            score += 18
        if title_n and title_n in candidate_n:
            score += 34
        else:
            title_words = set(title_n.split())
            cand_words = set(candidate_n.split())
            if title_words:
                score += 24 * (len(title_words & cand_words) / len(title_words))
        if album_n and album_n in candidate_n:
            score += 3
        low = f" {candidate_n} "
        if "official audio" in low:
            score += 16
        if "official" in low:
            score += 7
        if channel_n.endswith(" topic") or " topic " in channel_n:
            score += 10
        if artist_n and artist_n in channel_n:
            score += 7
        if "lyrics" in low:
            score -= 4
        for term in _BAD_VERSION_TERMS:
            if term in low and term not in title_n:
                score -= 18 if term in {"full album", "compilation", "playlist", "one hour", "1 hour"} else 8
        duration = c.get("duration")
        if expected_duration and duration:
            diff = abs(float(duration) - expected_duration)
            if diff <= 8:
                score += 10
            elif diff <= 25:
                score += 3
            elif diff > 90 or float(duration) > expected_duration * 2.2:
                score -= 30
            else:
                score -= 10
        elif duration and float(duration) > 900:
            score -= 30
        if score > best[0]:
            best = (score, c)
    if not best[1] or best[0] < 42:
        return MatchResult(best[0], "low", best[1])
    high_threshold = 66 if not expected_duration else 70
    if best[0] >= high_threshold:
        return MatchResult(best[0], "high", best[1])
    return MatchResult(best[0], "medium", best[1])


def find_item(payload: dict[str, Any], rec_id: str) -> dict[str, Any] | None:
    for section in payload.get("sections") or []:
        for item in section.get("items") or []:
            if item.get("id") == rec_id:
                return item
    return None


def find_item_for_user(user_key: str, payload: dict[str, Any], rec_id: str) -> dict[str, Any] | None:
    item = find_item(payload, rec_id)
    if item:
        remember_payload(user_key, payload)
        return item

    now = time.time()
    ttl = _settings().music_recommendations_ttl_seconds * 2
    cached_ts, cached_items = _ITEM_CACHE.get(user_key, (0, {}))
    if cached_items and now - cached_ts < ttl and rec_id in cached_items:
        return cached_items[rec_id]

    for key, (ts, cached_payload) in list(_SEED_CACHE.items()):
        if not key.startswith(f"{user_key}:") or now - ts > ttl:
            continue
        item = find_item(cached_payload, rec_id)
        if item:
            remember_payload(user_key, cached_payload)
            return item
    return None


def confirm_preview(item: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    artist = (item.get("artist") or {}).get("name") or ""
    track = (item.get("track") or {}).get("name") or ""
    album = (item.get("album") or {}).get("name") or ""
    key = song_key(artist, track, album)
    state = _preview_payload(result, "available", "high", key, manually_confirmed=True)
    cache = _preview_cache()
    cache[key] = {**state, "cacheKey": key}
    _write_preview_cache(cache)
    return state
