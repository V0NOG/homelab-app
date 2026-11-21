"""Public song and artist metadata search used before provider lookup."""

import asyncio
from collections import OrderedDict
import re
import time
from typing import Any

import httpx

from app.services.music.track_identity import _normalize_token


_ITUNES_SEARCH = "https://itunes.apple.com/search"
_DEEZER_SEARCH = "https://api.deezer.com/search"
_HEADERS = {"User-Agent": "PiMedia/1.0"}
_blocked_until: dict[str, float] = {}
_cache: OrderedDict[tuple[str, int], tuple[float, list[dict]]] = OrderedDict()


async def _rows(client: httpx.AsyncClient, url: str, params: dict, key: str) -> list[dict]:
    if _blocked_until.get(url, 0) > time.monotonic():
        return []
    try:
        response = await client.get(url, params=params)
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in {403, 429, 503}:
            retry = exc.response.headers.get("Retry-After", "")
            delay = min(300, max(30, int(retry))) if retry.isascii() and retry.isdecimal() and len(retry) < 5 else 45
            _blocked_until[url] = time.monotonic() + delay
        return []
    except (httpx.HTTPError, ValueError):
        return []
    rows = payload.get(key) if isinstance(payload, dict) else None
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


async def itunes_rows(client: httpx.AsyncClient, term: str, entity: str, limit: int) -> list[dict]:
    return await _rows(client, _ITUNES_SEARCH, {
        "term": term, "media": "music", "entity": entity, "limit": limit,
    }, "results")


async def deezer_rows(client: httpx.AsyncClient, term: str, limit: int) -> list[dict]:
    return await _rows(client, _DEEZER_SEARCH, {"q": term, "limit": limit}, "data")


def _words(value: str) -> list[str]:
    return [word for word in _normalize_token(value).split() if word != "and"]


def _relevant(query: list[str], value: str) -> bool:
    words = set(_words(value))
    return bool(query and all(word in words for word in query[:-1])
                and any(word.startswith(query[-1]) for word in words))


def _artwork_url(value: Any, size: int = 600) -> str:
    return re.sub(r"\d+x\d+bb", f"{size}x{size}bb", str(value or ""))


def _artist_result(row: dict[str, Any]) -> dict[str, Any] | None:
    artist = str(row.get("artistName") or "").strip()
    if not artist:
        return None
    return {
        "id": f"itunes-artist-{row.get('artistId') or artist.lower()}",
        "type": "artist",
        "title": artist,
        "label": artist,
        "artist": artist,
        "album": "",
        "genre": row.get("primaryGenreName") or "",
        "catalogUrl": row.get("artistLinkUrl") or "",
        "provider": "itunes_catalog",
        "source": "itunes_catalog",
    }


def _track_result(row: dict[str, Any]) -> dict[str, Any] | None:
    title = str(row.get("trackName") or "").strip()
    artist = str(row.get("artistName") or "").strip()
    if not title or not artist:
        return None
    release_date = str(row.get("releaseDate") or "")
    duration_ms = row.get("trackTimeMillis") or 0
    return {
        "id": f"itunes-track-{row.get('trackId') or f'{artist}-{title}'.lower()}",
        "type": "track",
        "title": title,
        "label": title,
        "track": title,
        "artist": artist,
        "album": row.get("collectionName") or "",
        "artworkUrl": _artwork_url(row.get("artworkUrl100") or row.get("artworkUrl60"), 600),
        "artworkThumbUrl": _artwork_url(row.get("artworkUrl100") or row.get("artworkUrl60"), 200),
        "genre": row.get("primaryGenreName") or "",
        "year": release_date[:4] if release_date else "",
        "duration": round(float(duration_ms) / 1000) if duration_ms else 0,
        "catalogUrl": row.get("trackViewUrl") or "",
        "catalogPreviewUrl": row.get("previewUrl") or "",
        "provider": "itunes_catalog",
        "source": "itunes_catalog",
    }


async def search(query: str, limit: int = 18) -> list[dict[str, Any]]:
    """Keep partial results and try other catalogues when track coverage is weak."""
    query = " ".join((query or "").split())[:180]
    words = _words(query)
    if not words:
        return []
    limit = max(1, min(int(limit), 25))
    key = (query.casefold(), limit)
    cached = _cache.get(key)
    if cached and cached[0] > time.monotonic():
        _cache.move_to_end(key)
        return cached[1]

    async with httpx.AsyncClient(timeout=2.5, trust_env=False, headers=_HEADERS) as client:
        artist_rows, track_rows = await asyncio.gather(
            itunes_rows(client, query, "musicArtist", min(5, limit)),
            itunes_rows(client, query, "song", limit),
        )
        artists = [item for row in artist_rows if (item := _artist_result(row))]
        tracks = [item for row in track_rows if (item := _track_result(row))]
        if not any(_relevant(words, f"{item['title']} {item['artist']}") for item in tracks):
            for row in await deezer_rows(client, query, limit):
                artist = row.get("artist") or {}
                album = row.get("album") or {}
                if not isinstance(artist, dict) or not isinstance(album, dict):
                    continue
                title, name = str(row.get("title") or "").strip(), str(artist.get("name") or "").strip()
                if not title or not name or not _relevant(words, f"{title} {name}"):
                    continue
                tracks.append({
                    "id": f"deezer-track-{row.get('id') or f'{name}-{title}'}",
                    "type": "track", "title": title, "label": title, "track": title,
                    "artist": name, "album": album.get("title") or "",
                    "artworkUrl": album.get("cover_big") or album.get("cover_xl") or "",
                    "artworkThumbUrl": album.get("cover_medium") or "",
                    "duration": row.get("duration") or 0,
                    "catalogUrl": row.get("link") or "", "catalogPreviewUrl": row.get("preview") or "",
                    "provider": "deezer_catalog", "source": "deezer_catalog",
                })
                if _relevant(words, name):
                    artists.append({
                        "id": f"deezer-artist-{artist.get('id') or name}",
                        "type": "artist", "title": name, "label": name, "artist": name, "album": "",
                        "provider": "deezer_catalog", "source": "deezer_catalog",
                    })
    if not any(_relevant(words, f"{item['title']} {item['artist']}") for item in tracks) and len(query) >= 4:
        tracks.extend(await _musicbrainz_tracks(words, limit))

    results = _rank(query, words, artists, tracks, limit)
    if results:
        _cache[key] = (time.monotonic() + 90, results)
        _cache.move_to_end(key)
        if len(_cache) > 128:
            _cache.popitem(last=False)
    return results


async def _musicbrainz_tracks(words: list[str], limit: int) -> list[dict]:
    from app.services.music import tagger

    # Use the same request gate as import tagging. A suggestion may time out
    # while a tag job owns that gate, without delaying the import or the UI.
    terms = " AND ".join(
        f"(recording:{tagger._quoted(word)} OR artistname:{tagger._quoted(word)})" for word in words
    )
    try:
        async with asyncio.timeout(2.5):
            async with httpx.AsyncClient(headers=tagger._HEADERS, timeout=2, trust_env=False) as client:
                rows = await tagger._search_musicbrainz(client, terms)
    except (TimeoutError, httpx.HTTPError, ValueError):
        return []
    out = []
    for row in rows:
        title, ident = str(row.get("title") or ""), str(row.get("id") or "")
        artist = tagger._artist_credit(row.get("artist-credit") or [])
        if not title or not artist or not ident:
            continue
        releases = [release for release in row.get("releases") or [] if release.get("title")]
        releases.sort(key=lambda release: (tagger._release_rank(release["title"]), release.get("date") or "9999"))
        out.append({
            "id": f"musicbrainz-track-{ident}", "type": "track", "title": title, "label": title, "track": title,
            "artist": artist, "album": releases[0]["title"] if releases else "",
            "duration": round((row.get("length") or 0) / 1000),
            "catalogUrl": f"https://musicbrainz.org/recording/{ident}",
            "provider": "musicbrainz_catalog", "source": "musicbrainz_catalog",
        })
        if len(out) >= limit:
            break
    return out


def _rank(query: str, words: list[str], artists: list[dict], tracks: list[dict], limit: int) -> list[dict]:
    artwork_by_artist = {
        item["artist"].casefold(): item["artworkUrl"]
        for item in tracks
        if item.get("artist") and item.get("artworkUrl")
    }
    artwork_thumb_by_artist = {
        item["artist"].casefold(): item["artworkThumbUrl"]
        for item in tracks
        if item.get("artist") and item.get("artworkThumbUrl")
    }
    for item in artists:
        item["artworkUrl"] = artwork_by_artist.get(item["artist"].casefold(), "")
        item["artworkThumbUrl"] = artwork_thumb_by_artist.get(item["artist"].casefold(), "")
    exact_artists = [item for item in artists if _words(item["title"]) == words]
    requested = set(words)
    tracks.sort(key=lambda item: (
        not _relevant(words, f"{item['title']} {item['artist']}"),
        item["title"].casefold() != query.casefold(),
        _words(item["artist"]) != words,
        len(set(_words(item["title"])) - requested) if not _relevant(words, item["artist"]) else 0,
    ))

    seen: set[str] = set()
    results: list[dict[str, Any]] = []
    for item in [*exact_artists, *tracks, *artists]:
        key = f"{item['type']}:{' '.join(_words(item['artist']))}:{' '.join(_words(item['title']))}"
        if key in seen:
            continue
        seen.add(key)
        results.append(item)
        if len(results) >= limit:
            break
    return results
