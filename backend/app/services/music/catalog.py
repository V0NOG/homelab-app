"""Public song and artist metadata search used before provider lookup."""

import asyncio
import re
from typing import Any

import httpx


_ITUNES_SEARCH = "https://itunes.apple.com/search"
_HEADERS = {"User-Agent": "PiMedia/1.0"}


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
    """Return real artist and track identities, with exact artists first."""
    query = (query or "").strip()
    if not query:
        return []
    limit = max(1, min(int(limit), 25))

    async with httpx.AsyncClient(timeout=8.0, trust_env=False, headers=_HEADERS) as client:
        async def fetch(entity: str, size: int) -> list[dict[str, Any]]:
            response = await client.get(
                _ITUNES_SEARCH,
                params={"term": query, "media": "music", "entity": entity, "limit": str(size)},
            )
            response.raise_for_status()
            return response.json().get("results") or []

        artist_rows, track_rows = await asyncio.gather(
            fetch("musicArtist", min(5, limit)),
            fetch("song", limit),
        )

    artists = [item for row in artist_rows if (item := _artist_result(row))]
    tracks = [item for row in track_rows if (item := _track_result(row))]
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
    needle = query.casefold()
    artists.sort(key=lambda item: (item["title"].casefold() != needle, item["title"].casefold()))
    tracks.sort(key=lambda item: (
        item["title"].casefold() != needle,
        item["artist"].casefold() != needle,
        item["title"].casefold(),
    ))

    seen: set[str] = set()
    results: list[dict[str, Any]] = []
    for item in [*artists, *tracks]:
        key = f"{item['type']}:{item['artist']}:{item.get('title', '')}".casefold()
        if key in seen:
            continue
        seen.add(key)
        results.append(item)
        if len(results) >= limit:
            break
    return results
