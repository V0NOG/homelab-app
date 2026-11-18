"""Spotify/converter CSV normalization for music playlist imports."""
from __future__ import annotations

import csv
import io
import re
from typing import Any


_ALIASES = {
    "artist": ("artist", "artists", "artist name", "artist names", "artist name(s)"),
    "title": ("title", "song", "track", "track name", "song title"),
    "album": ("album", "album name"),
    "duration": ("duration", "track duration", "duration ms", "duration (ms)", "track duration (ms)"),
    "spotify_track_id": ("spotify track id", "spotify id", "track id", "track uri", "spotify uri", "spotify track uri", "track url", "spotify track url"),
    "isrc": ("isrc",),
    "genres": ("genres", "genre", "artist genres"),
    "bpm": ("bpm", "tempo"),
    "energy": ("energy",),
    "dance": ("dance", "danceability"),
    "acoustic": ("acoustic", "acousticness"),
    "instrumental": ("instrumental", "instrumentalness"),
    "valence": ("valence",),
    "download": ("download",),
}


def _header(value: Any) -> str:
    text = str(value or "").lstrip("\ufeff").strip().lower()
    return re.sub(r"[_\-]+", " ", re.sub(r"\s+", " ", text))


def _duration_seconds(value: Any, milliseconds: bool = False) -> int:
    raw = str(value or "").strip()
    if not raw:
        return 0
    try:
        if ":" not in raw:
            number = float(raw)
            # Spotify's native export formats often express duration in ms.
            return max(0, round(number / 1000 if milliseconds or number > 10_000 else number))
        parts = [int(part) for part in raw.split(":")]
        if len(parts) == 2:
            return max(0, parts[0] * 60 + parts[1])
        if len(parts) == 3:
            return max(0, parts[0] * 3600 + parts[1] * 60 + parts[2])
    except (TypeError, ValueError, OverflowError):
        return 0
    return 0


def parse_tracks(content: bytes | str) -> list[dict[str, Any]]:
    """Return canonical track dictionaries from common Spotify CSV variants."""
    if isinstance(content, bytes):
        text = content.decode("utf-8-sig", errors="replace")
    else:
        text = str(content or "").lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text))
    tracks: list[dict[str, Any]] = []
    for raw_row in reader:
        row = {_header(key): str(value or "").strip() for key, value in raw_row.items() if key is not None}

        def value(name: str) -> str:
            return next((row.get(alias, "") for alias in _ALIASES[name] if row.get(alias)), "")

        artist = value("artist")
        title = value("title")
        if not title:
            continue
        duration_key = next((key for key in _ALIASES["duration"] if row.get(key)), "")
        spotify_id = value("spotify_track_id")
        if spotify_id.startswith("spotify:track:"):
            spotify_id = spotify_id.removeprefix("spotify:track:")
        elif spotify_id.startswith("https://open.spotify.com/track/"):
            spotify_id = spotify_id.rsplit("/", 1)[-1].split("?", 1)[0]
        track = {
            "artist": artist,
            "title": title,
            "album": value("album"),
            "duration": _duration_seconds(row.get(duration_key), milliseconds="ms" in duration_key),
            "spotify_track_id": spotify_id,
            "isrc": value("isrc"),
            "genres": value("genres"),
            "bpm": value("bpm"),
            "energy": value("energy"),
            "dance": value("dance"),
            "acoustic": value("acoustic"),
            "instrumental": value("instrumental"),
            "valence": value("valence"),
            "download": value("download") or "1",
        }
        tracks.append(track)
    return tracks


def primary_artist(track: dict[str, Any]) -> str:
    """Use the lead Spotify artist for search while retaining full credits."""
    artist = str(track.get("artist") or "").strip()
    return re.split(r"\s*(?:,|;|\bfeat\.?\b|\bft\.?\b)\s*", artist, maxsplit=1, flags=re.IGNORECASE)[0].strip()


def serialize_tracks(tracks: list[dict[str, Any]]) -> bytes:
    """Serialize normalized rows so the queue worker sees the same identities."""
    fields = [
        "artist", "title", "album", "duration", "spotify_track_id", "isrc",
        "genres", "bpm", "energy", "dance", "acoustic", "instrumental",
        "valence", "download",
    ]
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=fields)
    writer.writeheader()
    for track in tracks:
        writer.writerow({field: track.get(field, "") for field in fields})
    return out.getvalue().encode("utf-8")
