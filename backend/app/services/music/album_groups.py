"""Reuse the album tags already used by Navidrome for a verified release."""

import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from mutagen import File, MutagenError
from mutagen.id3 import TALB, TDRL, TPE2, TXXX
from mutagen.mp4 import MP4FreeForm

from app.services.music.tagger import _album_identity, _artist_key, _close_spelling, _match_key


# Keep the track artist and recording date out of the album grouping fields.
_FIELDS = {
    ".mp3": ("TALB", "TPE2", "TXXX:MusicBrainz Album Id", "TDRL", "TXXX:ALBUMVERSION"),
    ".m4a": ("©alb", "aART", "----:com.apple.iTunes:MusicBrainz Album Id", "©day", "----:com.apple.iTunes:ALBUMVERSION"),
    ".flac": ("album", "albumartist", "musicbrainz_albumid", "releasedate", "albumversion"),
}


@dataclass(frozen=True)
class AlbumTags:
    album: str = ""
    album_artist: str = ""
    release_mbid: str = ""
    release_date: str = ""
    album_version: str = ""


def _tag_text(tags, key: str) -> str:
    values = getattr(tags.get(key), "text", None) or tags.get(key)
    if not values:
        return ""
    value = values[0] if isinstance(values, (tuple, list)) else values
    return (value.decode("utf-8", errors="replace") if isinstance(value, bytes) else str(value)).strip()


def read(path: Path) -> AlbumTags:
    try:
        audio = File(path)
        if audio and audio.tags is not None and path.suffix.lower() in _FIELDS:
            tags = audio.tags
            suffix = path.suffix.lower()
            values = [_tag_text(tags, key) for key in _FIELDS[suffix]]
            if suffix == ".flac" and not values[3]:
                values[3] = _tag_text(tags, "year")
            return AlbumTags(*values)
    except (MutagenError, OSError, ValueError):
        pass
    return AlbumTags()


class AlbumIndex:
    def __init__(self, root: Path, *additional: Path):
        self.by_name = defaultdict(dict)
        self.by_id = defaultdict(dict)
        for path in dict.fromkeys(path for folder in (root, *additional) for path in library_paths(folder)):
            album = read(path)
            if not album.album or not album.album_artist:
                continue
            self.by_name[_artist_key(album.album_artist), _match_key(album.album)][path] = album
            if album.release_mbid:
                self.by_id[album.release_mbid.lower()][path] = album


def library_paths(root: Path) -> list[Path]:
    return [path for path in root.rglob("*")
            if path.suffix.lower() in _FIELDS and path.is_file() and not path.is_symlink()
            and not any(part.startswith(".atrium-") for part in path.relative_to(root).parts)]


def choose(current: AlbumTags, artist: str, match: dict | None,
           library: AlbumIndex, *, source: Path) -> AlbumTags | None:
    """Prefer an established local album when its identity agrees with the track."""
    match = match or {}
    name = _match_key(current.album)
    verified_name = _match_key(match.get("album", ""))
    placeholder = name in {"", "unknown album"}
    spelling = (name != verified_name and _close_spelling(name, verified_name, .92)
                and _album_identity(current.album) == name and _album_identity(match.get("album", "")) == verified_name
                and len(name.split()) == len(verified_name.split())
                and re.findall(r"\d+", name) == re.findall(r"\d+", verified_name))
    release_id = current.release_mbid.lower()
    use_verified_name = (placeholder or spelling) and not release_id and not current.album_version
    credited_artist = current.album_artist or match.get("album_artist") or artist
    artist_key = _artist_key(credited_artist)
    names = (name, verified_name) if use_verified_name and verified_name else (name,)
    peers = dict(library.by_id.get(release_id, {}))
    if not release_id:
        for album_name in names:
            peers.update(library.by_name.get((artist_key, album_name), {}))
        # Legacy downloads often copied a multi-artist track credit into the
        # album artist, or omitted it. Prefer an exact album and lead artist
        # only when no established album uses the full credit.
        if not peers and ", " in credited_artist and (
            not current.album_artist or _artist_key(current.album_artist) == _artist_key(artist)
        ):
            lead_artist = _artist_key(credited_artist.split(", ", 1)[0])
            for album_name in names:
                peers.update(library.by_name.get((lead_artist, album_name), {}))
    if placeholder and not release_id and not current.album_version and match.get("release_mbid"):
        peers.update(library.by_id.get(match["release_mbid"].lower(), {}))

    candidates: Counter[AlbumTags] = Counter()
    for peer in peers.values():
        version_conflict = current.album_version and current.album_version != peer.album_version
        date_conflict = (current.release_date and peer.release_date
                         and not _compatible_dates(current.release_date, peer.release_date))
        if not release_id and (version_conflict or date_conflict):
            continue
        candidates[peer] += 1

    if not current.release_mbid:
        ids = {group.release_mbid.lower() for group in candidates if group.release_mbid}
        dates = {group.release_date for group in candidates if group.release_date}
        versions = {group.album_version for group in candidates}
        if len(ids) > 1 or len(versions) > 1 or (dates and any(not _compatible_dates(max(dates), date) for date in dates)):
            return None
    ranked = candidates.most_common(2)
    if not ranked or (len(ranked) == 2 and ranked[0][1] == ranked[1][1]):
        return None
    group = ranked[0][0]
    return group if group != current and any(path != source and peer == group for path, peer in peers.items()) else None


def _compatible_dates(first: str, second: str) -> bool:
    return first == second or first.startswith(second + "-") or second.startswith(first + "-")


def write(path: Path, group: AlbumTags) -> None:
    audio = File(path)
    if audio is None:
        raise OSError("could not open audio to group album")
    if audio.tags is None:
        audio.add_tags()
    tags = audio.tags
    suffix = path.suffix.lower()
    keys = _FIELDS[suffix]
    if suffix == ".flac" and "year" in tags:
        del tags["year"]
    values = (group.album, group.album_artist, group.release_mbid, group.release_date, group.album_version)
    for key, value in zip(keys, values):
        if not value:
            if key in tags:
                del tags[key]
        elif suffix == ".mp3":
            frames = {"TALB": TALB, "TPE2": TPE2, "TDRL": TDRL}
            tags[key] = (frames[key](encoding=3, text=value) if key in frames
                         else TXXX(encoding=3, desc=key.split(":", 1)[1], text=value))
        elif suffix == ".m4a" and key.startswith("----:"):
            tags[key] = [MP4FreeForm(value.encode("utf-8"))]
        else:
            tags[key] = [value]
    audio.save()
