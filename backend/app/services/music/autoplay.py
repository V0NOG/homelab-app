"""Song radio: library songs that suit a seed song, for queue autoplay.

When someone plays one song and the queue is about to run out, the player
asks for songs "like this one" and appends them under Up next. Everything
returned is already in Navidrome, so it plays straight away.

Sources, best first, mixed so one artist does not take over:
  1. Navidrome's own getSimilarSongs2 (works when Navidrome has Last.fm).
  2. Artists the recommendation provider (Deezer by default) calls similar,
     matched against artists in the library.
  3. More songs by the same artist.
  4. Songs in the same genre.
  5. Anything else from the library, so the music keeps going.
"""
from __future__ import annotations

import asyncio
import logging
import random
from typing import Any, Optional

from app.services.media import navidrome as nav

logger = logging.getLogger("music.autoplay")

_PER_ARTIST_CAP = 2
_PROVIDER_TIMEOUT = 4.0


def _norm(value: Any) -> str:
    return " ".join(str(value or "").casefold().replace("&", "and").split())


def _song_key(song: dict[str, Any]) -> str:
    return f"{_norm(song.get('artist'))}|{_norm(song.get('title'))}"


async def _navidrome_similar(song_id: str, count: int, user: Optional[str], password: Optional[str]) -> list[dict[str, Any]]:
    try:
        resp = await nav._get("/rest/getSimilarSongs2.view", {"id": song_id, "count": str(count)},
                              user=user, password=password, timeout=_PROVIDER_TIMEOUT)
    except Exception:  # pragma: no cover - _get already swallows errors
        return []
    rows = nav._as_list((resp.get("similarSongs2") or {}).get("song"))
    return [nav._song_public(s) for s in rows if isinstance(s, dict)]


async def _similar_artists(artist: str) -> list[str]:
    if not artist:
        return []
    try:
        from app.services.music import recommendations as recs
        rows = await asyncio.wait_for(recs.provider().get_similar_artists(artist, limit=12), _PROVIDER_TIMEOUT)
    except Exception as exc:
        logger.debug("similar artists for %r failed: %s", artist, exc)
        return []
    return [str(r.get("artist") or "") for r in rows or [] if r.get("artist")]


def build_radio(seed: dict[str, Any], catalog: list[dict[str, Any]], *,
                navidrome_similar: list[dict[str, Any]] | None = None,
                similar_artists: list[str] | None = None,
                exclude: set[str] | None = None,
                limit: int = 20,
                rng: random.Random | None = None) -> list[dict[str, Any]]:
    """Pure mixing step, kept separate so it can be tested without a server."""
    rng = rng or random.Random()
    exclude = set(exclude or set())
    seed_id = str(seed.get("id") or "")
    seed_artist = _norm(seed.get("artist"))
    seed_genre = _norm(seed.get("genre"))
    seed_title = str(seed.get("title") or "this song")
    exclude.add(seed_id)

    by_artist: dict[str, list[dict[str, Any]]] = {}
    for song in catalog:
        by_artist.setdefault(_norm(song.get("artist")), []).append(song)

    def shuffled(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        rows = list(rows)
        rng.shuffle(rows)
        return rows

    buckets: list[list[tuple[dict[str, Any], str]]] = []
    buckets.append([(s, f"Similar to {seed_title}") for s in navidrome_similar or []])
    related: list[tuple[dict[str, Any], str]] = []
    for name in similar_artists or []:
        rows = by_artist.get(_norm(name)) or []
        related.extend((s, f"Similar to {seed.get('artist') or seed_title}") for s in shuffled(rows)[:3])
    buckets.append(shuffled(related))
    same_artist = [s for s in by_artist.get(seed_artist, []) if seed_artist]
    buckets.append([(s, f"More from {seed.get('artist')}") for s in shuffled(same_artist)])
    genre_rows = [s for s in catalog if seed_genre and _norm(s.get("genre")) == seed_genre and _norm(s.get("artist")) != seed_artist]
    buckets.append([(s, str(seed.get("genre") or "Same genre")) for s in shuffled(genre_rows)])

    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set(exclude)
    seen_keys: set[str] = {_song_key(seed)}
    per_artist: dict[str, int] = {}

    def take(song: dict[str, Any], reason: str, cap: int) -> bool:
        sid = str(song.get("id") or "")
        key = _song_key(song)
        artist = _norm(song.get("artist"))
        if not sid or sid in seen_ids or key in seen_keys:
            return False
        if per_artist.get(artist, 0) >= cap:
            return False
        seen_ids.add(sid)
        seen_keys.add(key)
        per_artist[artist] = per_artist.get(artist, 0) + 1
        out.append({**song, "reason": reason, "autoplay": True})
        return True

    # Round-robin across sources so the radio feels mixed, not one block of
    # the same artist followed by one block of the genre.
    cursors = [0] * len(buckets)
    while len(out) < limit and any(cursors[i] < len(b) for i, b in enumerate(buckets)):
        for i, bucket in enumerate(buckets):
            while cursors[i] < len(bucket):
                song, reason = bucket[cursors[i]]
                cursors[i] += 1
                if take(song, reason, _PER_ARTIST_CAP + (1 if i == 2 else 0)):
                    break
            if len(out) >= limit:
                break

    if len(out) < limit:
        for song in shuffled(catalog):
            if len(out) >= limit:
                break
            take(song, "From your library", _PER_ARTIST_CAP)
    return out


def find_seed(catalog: list[dict[str, Any]], title: str, artist: str, album: str = "") -> dict[str, Any] | None:
    """Match a non-Navidrome song (local file, preview) to the library, or make a stand-in seed."""
    t, a = _norm(title), _norm(artist)
    if not t and not a:
        return None
    for song in catalog:
        if t and a and _norm(song.get("title")) == t and _norm(song.get("artist")) == a:
            return song
    # Not in the library (e.g. a "Made for you" preview): seed on the artist so
    # the radio still finds similar library songs.
    genre = next((s.get("genre") for s in catalog if a and _norm(s.get("artist")) == a and s.get("genre")), "")
    return {"id": "", "title": title, "artist": artist, "album": album, "genre": genre or ""}


async def similar_songs(song_id: str, *, limit: int = 20, exclude: set[str] | None = None,
                        title: str = "", artist: str = "", album: str = "",
                        user: Optional[str] = None, password: Optional[str] = None) -> dict[str, Any]:
    song_id = str(song_id or "").strip()
    limit = max(1, min(int(limit or 20), 50))
    payload = await nav.songs(limit=5000, user=user, password=password)
    catalog = [s for s in payload.get("items") or [] if s.get("id")]
    seed = next((s for s in catalog if str(s.get("id")) == song_id), None)
    if seed is None and song_id:
        resp = await nav._get("/rest/getSong.view", {"id": song_id}, user=user, password=password, timeout=4.0)
        raw = resp.get("song")
        seed = nav._song_public(raw) if isinstance(raw, dict) else None
    if seed is None:
        seed = find_seed(catalog, title, artist, album)
    if seed is None:
        return {"seed": None, "items": []}
    seed_id = str(seed.get("id") or "")
    nav_similar, artists = await asyncio.gather(
        _navidrome_similar(seed_id, limit, user, password) if seed_id else asyncio.sleep(0, result=[]),
        _similar_artists(str(seed.get("artist") or "")),
    )
    items = build_radio(seed, catalog, navidrome_similar=nav_similar, similar_artists=artists,
                        exclude=exclude, limit=limit)
    return {"seed": {"id": seed.get("id"), "title": seed.get("title"), "artist": seed.get("artist")}, "items": items}
