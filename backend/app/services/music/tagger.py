"""
Post-download audio tagger.
Queries MusicBrainz for a release match, fetches cover art from the
Cover Art Archive, and embeds it into the file with mutagen.

Used for files that bypass beets (user-folder downloads and beets fallback).
"""
import asyncio
import hashlib
import ipaddress
import logging
import re
import socket
import unicodedata
from dataclasses import replace
from difflib import SequenceMatcher
from pathlib import Path
from typing import Optional, TYPE_CHECKING
from urllib.parse import urlparse, urlsplit

import httpx

from app.services.music.track_identity import canonicalize, clean_youtube_title, known_album, _split_artist_title

if TYPE_CHECKING:
    from app.services.music.album_groups import AlbumIndex

logger = logging.getLogger("music.tagger")

_MB_SEARCH = "https://musicbrainz.org/ws/2/recording"
_CAA_FRONT = "https://coverartarchive.org/release/{mbid}/front"
_HEADERS = {
    "User-Agent": "homelab-tagger/1.0 (stormbreaker128@gmail.com)",
    "Accept": "application/json",
}
_TIMEOUT = 15.0
_ARTWORK_TIMEOUT = 10.0
_ITUNES_SEARCH = "https://itunes.apple.com/search"
_SIDECAR_NAMES = {
    "cover.jpg", "cover.jpeg", "cover.png",
    "folder.jpg", "folder.jpeg", "folder.png",
    "front.jpg", "front.jpeg", "front.png",
}


def _read_artist_title(path: Path) -> tuple[str, str]:
    """
    Extract artist + title from ID3 tags. yt-dlp puts the full video title in
    TIT2 (often "Artist - Song (Official Video)"), so we parse and clean it.
    """
    artist = ""
    title = ""
    try:
        from mutagen.id3 import ID3
        tags = ID3(str(path))
        raw_title = str(tags.get("TIT2") or "").strip()
        raw_artist = str(tags.get("TPE1") or "").strip()

        if " - " in raw_title:
            a, t = _split_artist_title(raw_title)
            title = clean_youtube_title(t)
            artist = clean_youtube_title(a) if a else clean_youtube_title(raw_artist)
        else:
            title = clean_youtube_title(raw_title)
            artist = clean_youtube_title(raw_artist)
    except Exception:
        pass

    if not title:
        stem = path.stem
        if " - " in stem:
            a, t = stem.split(" - ", 1)
            artist, title = clean_youtube_title(a.strip()), clean_youtube_title(t.strip())
        else:
            title = clean_youtube_title(stem)

    # Strip trailing "- Topic" from yt-dlp channel names
    artist = artist.removesuffix(" - Topic").strip()
    return artist, title


def _read_audio_metadata(path: Path) -> dict[str, str]:
    """Read common artist/title/album tags from imported audio files."""
    metadata = {"artist": "", "title": "", "album": ""}
    suffix = path.suffix.lower()
    try:
        if suffix == ".mp3":
            from mutagen.id3 import ID3
            tags = ID3(str(path))
            metadata["artist"] = str(tags.get("TPE1") or "").strip()
            metadata["title"] = str(tags.get("TIT2") or "").strip()
            metadata["album"] = str(tags.get("TALB") or "").strip()
        elif suffix == ".flac":
            from mutagen.flac import FLAC
            audio = FLAC(str(path))
            metadata["artist"] = (audio.get("artist") or [""])[0].strip()
            metadata["title"] = (audio.get("title") or [""])[0].strip()
            metadata["album"] = (audio.get("album") or [""])[0].strip()
        elif suffix == ".m4a":
            from mutagen.mp4 import MP4
            audio = MP4(str(path))
            metadata["artist"] = (audio.get("\xa9ART") or [""])[0].strip()
            metadata["title"] = (audio.get("\xa9nam") or [""])[0].strip()
            metadata["album"] = (audio.get("\xa9alb") or [""])[0].strip()
    except Exception:
        pass

    if not metadata["title"] or not metadata["artist"]:
        artist, title = _read_artist_title(path)
        metadata["artist"] = metadata["artist"] or artist
        metadata["title"] = metadata["title"] or title
    return metadata


def has_embedded_cover(path: Path) -> bool:
    """Detect embedded cover art in common audio containers."""
    suffix = path.suffix.lower()
    try:
        if suffix == ".mp3":
            from mutagen.id3 import ID3
            tags = ID3(str(path))
            return bool(tags.getall("APIC"))
        if suffix == ".flac":
            from mutagen.flac import FLAC
            return bool(FLAC(str(path)).pictures)
        if suffix == ".m4a":
            from mutagen.mp4 import MP4
            return bool(MP4(str(path)).get("covr"))
    except Exception as e:
        logger.debug("cover detection failed for %s: %s", path.name, e)
    return False


def has_sidecar_cover(path: Path) -> bool:
    """Detect common cover-art sidecar files next to the imported track."""
    try:
        parent = path.parent
        if not parent.exists():
            return False
        existing = {p.name.lower() for p in parent.iterdir() if p.is_file()}
        return bool(existing & _SIDECAR_NAMES)
    except Exception:
        return False


def has_cover_art(path: Path) -> bool:
    return has_embedded_cover(path) or has_sidecar_cover(path)


_CREDIT_SEPARATOR = re.compile(r"\s*;\s*|\s+\b(?:feat(?:uring)?|ft)\.?\s+", re.I)
_EDITION_SUFFIX = re.compile(
    r"\s*(?:[-–:]\s*)?[([]?(?:(?:\d{4}|\d+(?:st|nd|rd|th) anniversary)\s+)?"
    r"(?:expanded|deluxe|special|collector.s|anniversary) edition[)\]]?\s*$", re.I
)
_VARIANT = re.compile(r"\b(?:live|demo|refix|remix(?:ed)?|karaoke|instrumental|acoustic|"
                      r"radio edit|short edit|extended (?:mix|version)|sped up|slowed)\b", re.I)
_UNSUITABLE_RELEASE = {"live", "compilation", "remix", "dj-mix", "interview", "demo", "mixtape/street"}
_MB_GATE = asyncio.Lock()
_MB_LAST_REQUEST = 0.0


class CatalogUnavailable(Exception):
    """A catalog request failed before lookup could finish."""


def _match_key(value: str) -> str:
    text = unicodedata.normalize("NFKD", value.casefold())
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.replace("’", "").replace("'", "").replace("&", " and ")
    return " ".join(re.sub(r"[^\w]+", " ", text).split())


def _lead_artist(artist: str) -> str:
    return _CREDIT_SEPARATOR.split(artist, maxsplit=1)[0].strip()


def _artist_key(artist: str) -> str:
    return _match_key(_lead_artist(artist)).removeprefix("the ")


def _artist_credit(credits: list[dict]) -> str:
    return "".join(str(credit.get("name") or (credit.get("artist") or {}).get("name") or "")
                   + str(credit.get("joinphrase") or "") for credit in credits).strip()


def _album_identity(album: str) -> str:
    return _match_key(_EDITION_SUFFIX.sub("", album))


def _release_rank(album: str, album_artist: str = "", artist: str = "", *, single: bool = False) -> int:
    """Prefer artist albums over standalone releases and compilations."""
    compilation = re.search(
        r"\b(?:singles|collection|greatest hits|best of|anthology|compilation|essential|"
        r"retrospective|soundtrack|various artists)\b", album, re.I,
    )
    other_artist = bool(album_artist and artist and _artist_key(album_artist) != _artist_key(artist))
    if compilation or other_artist:
        return 2
    return 1 if single or re.search(r"(?:\s[-–]\s|\s)\b(?:single|ep)$", album, re.I) else 0


def _expanded_release(album: str) -> bool:
    return bool(re.search(r"\b(?:deluxe|expanded|anniversary|remaster(?:ed)?)\b", album, re.I))


def _variants(title: str, comment: str = "") -> set[str]:
    # Bare titles can contain these words. Only use metadata comments and
    # explicit title qualifiers as evidence of a different performance.
    qualifiers = re.findall(r"[([]([^()\[\]]+)[)\]]", title)
    qualifiers.extend(re.split(r"\s[-–—]\s", title)[1:])
    return {term.casefold().removesuffix("ed")
            for term in _VARIANT.findall(" ".join([comment, *qualifiers]))}


def _close_spelling(first: str, second: str, minimum: float) -> bool:
    return (min(len(first), len(second)) >= 6
            and SequenceMatcher(None, first, second, autojunk=False).ratio() >= minimum)


def _release_options(releases: list[dict], album: str):
    album_key = _match_key(album)
    for release in releases:
        if not release.get("id") or (release.get("status") or "").casefold() != "official":
            continue
        group = release.get("release-group") or {}
        secondary = {str(kind).casefold() for kind in group.get("secondary-types") or []}
        if secondary & _UNSUITABLE_RELEASE:
            continue
        name = str(release.get("title") or group.get("title") or "")
        group_name = str(group.get("title") or name)
        if re.search(r"\b(?:live at|live in|concert broadcast|greatest hits|eleven promos|alive in the)\b", name, re.I):
            continue
        direct = bool(album_key and album_key in {_match_key(name), _match_key(group_name)})
        base = bool(album_key and _album_identity(album) in {_album_identity(name), _album_identity(group_name)})
        anchor = 2 if direct else 1 if base else 0
        primary = (group.get("primary-type") or "").casefold()
        if not anchor and primary not in {"album", "single", "ep"}:
            continue
        if primary in {"other", "broadcast"}:
            continue
        yield release, name, anchor, primary == "album"


def select_recording(recordings: list[dict], artist: str, title: str, album: str = "",
                     duration: float = 0, isrc: str = "", *, prefer_original: bool = False) -> Optional[dict]:
    artist_key = _artist_key(artist)
    title_key = _match_key(canonicalize(title=title)["clean_title"])
    variants = _variants(title)
    matches = []
    for recording in recordings:
        if recording.get("video") is True:
            continue
        credit = recording.get("artist-credit") or []
        names = [str(item.get("name") or (item.get("artist") or {}).get("name") or "") for item in credit]
        credited_artist = _artist_credit(credit)
        found_title = str(recording.get("title") or "")
        found_key = _match_key(canonicalize(title=found_title)["clean_title"])
        verified_isrc = bool(isrc and isrc.upper() in {str(code).upper() for code in recording.get("isrcs") or []})
        if not verified_isrc and (not artist_key or not title_key or
                                  variants != _variants(found_title, str(recording.get("disambiguation") or ""))):
            continue
        artist_exact = bool(artist_key and artist_key in {_artist_key(credited_artist), _artist_key(names[0]) if names else ""})
        title_exact = bool(title_key and title_key == found_key)
        if not verified_isrc and not (artist_exact or title_exact):
            continue
        length = float(recording.get("length") or 0) / 1000
        delta = abs(length - duration) if duration and length else float("inf")
        if not verified_isrc and duration and length and delta > max(10, min(18, duration * .06)):
            continue
        fuzzy = not artist_exact or not title_exact
        for release, name, anchor, studio in _release_options(recording.get("releases") or [], album):
            if fuzzy and not verified_isrc:
                # A spelling repair needs two independent corroborators.
                if not anchor or delta > max(3, min(8, duration * .025)):
                    continue
                if not title_exact and not _close_spelling(title_key, found_key, .87):
                    continue
                if not artist_exact and not any(_close_spelling(artist_key, _artist_key(value), .88)
                                                for value in [credited_artist, *names[:1]]):
                    continue
            score = (-int(verified_isrc), int(fuzzy), -anchor, -int(studio),
                     str(release.get("date") or "9999"), delta)
            album_artist = _artist_credit(release.get("artist-credit") or []) or (names[0] if names else artist)
            if prefer_original:
                score = (-int(verified_isrc), int(fuzzy),
                         _release_rank(name, album_artist, artist, single=not studio),
                         int(_expanded_release(name)), str(release.get("date") or "9999"), -anchor, delta)
            matches.append((score, {
                "recording_title": _preserve_remaster_title(found_title or title, title), "artist": credited_artist or artist,
                "album": album if anchor and not prefer_original else name, "recording_mbid": recording.get("id") or "",
                "album_artist": album_artist,
                "release_mbid": release["id"], "match_kind": "isrc" if verified_isrc else "fuzzy" if fuzzy else "catalog",
                "duration_seconds": length, "release_date": str(release.get("date") or ""),
                "release_rank": _release_rank(name, album_artist, artist, single=not studio),
            }))
    if not matches:
        return None
    matches.sort(key=lambda match: match[0])
    score, best = matches[0]
    if best["match_kind"] == "fuzzy":
        for alternative_score, alternative in matches[1:]:
            if alternative_score[:4] == score[:4] and alternative["recording_mbid"] != best["recording_mbid"]:
                if abs(alternative_score[-1] - score[-1]) <= 3:
                    return None
    return best


def _quoted(value: str) -> str:
    return '"' + value.replace(chr(92), chr(92) * 2).replace('"', chr(92) + '"') + '"'


def _fuzzy_query(field: str, value: str) -> str:
    words = _match_key(value).split()
    terms = " AND ".join(word + ("~1" if len(word) >= 5 else "") for word in words)
    return f"{field}:({terms})" if terms else ""


async def _search_musicbrainz(client: httpx.AsyncClient, query: str) -> list[dict]:
    global _MB_LAST_REQUEST
    async with _MB_GATE:
        loop = asyncio.get_running_loop()
        delay = _MB_LAST_REQUEST + 1.1 - loop.time()
        if delay > 0:
            await asyncio.sleep(delay)
        _MB_LAST_REQUEST = loop.time()
        params = {"query": query, "fmt": "json", "limit": 35}
        try:
            response = await client.get(_MB_SEARCH, params=params)
        except (httpx.TimeoutException, httpx.NetworkError):
            retry_delay = 2.0
        else:
            retry_delay = _musicbrainz_retry_delay(response)
            if retry_delay is None:
                response.raise_for_status()
                return response.json().get("recordings") or []
        await asyncio.sleep(retry_delay)
        _MB_LAST_REQUEST = loop.time()
        response = await client.get(_MB_SEARCH, params=params)
        response.raise_for_status()
        return response.json().get("recordings") or []


def _musicbrainz_retry_delay(response: httpx.Response) -> float | None:
    if response.status_code not in {429, 502, 503, 504}:
        return None
    retry_after = response.headers.get("Retry-After")
    if retry_after is None:
        return 2.0
    if retry_after.isascii() and retry_after.isdecimal() and len(retry_after) <= 2:
        delay = int(retry_after)
        if delay <= 10:
            return max(2.0, float(delay))
    return None


async def _mb_lookup(artist: str, title: str, *, album: str = "", duration: float = 0, isrc: str = "",
                     report_unavailable: bool = False, prefer_original: bool = False) -> Optional[dict]:
    if not title:
        return None
    album = known_album(album)
    lead = _lead_artist(artist)
    parts = [f"recording:{_quoted(title)}"]
    if lead:
        parts.append(f"artistname:{_quoted(lead)}")
    exact = " AND ".join(parts)
    queries = [f"isrc:{_quoted(isrc)}"] if isrc else []
    if album and not prefer_original:
        stripped_album = _EDITION_SUFFIX.sub("", album)
        queries.append(f"{exact} AND release:{_quoted(stripped_album)}")
    queries.append(exact)
    broad = " AND ".join(filter(None, (_fuzzy_query("recording", title), _fuzzy_query("artistname", lead))))
    if broad:
        queries.append(broad)

    unavailable = ""
    recordings = {}
    async with httpx.AsyncClient(headers=_HEADERS, timeout=_TIMEOUT, trust_env=False) as client:
        passes = list(dict.fromkeys(queries))
        for index, query in enumerate(passes):
            try:
                for row in await _search_musicbrainz(client, query):
                    ident = row.get("id")
                    if not ident:
                        continue
                    prior = recordings.get(ident, {})
                    releases = {release.get("id"): release
                                for release in [*(prior.get("releases") or []), *(row.get("releases") or [])]}
                    recordings[ident] = {**prior, **row, "releases": list(releases.values())}
            except (httpx.HTTPError, ValueError, TypeError) as exc:
                unavailable = f"HTTP {exc.response.status_code}" if isinstance(exc, httpx.HTTPStatusError) else type(exc).__name__
                logger.debug("MusicBrainz metadata lookup unavailable: %s", unavailable)
                break
            match = select_recording(list(recordings.values()), artist, title, album, duration, isrc,
                                     prefer_original=prefer_original)
            if match and (match["match_kind"] != "fuzzy" or index == len(passes) - 1) and (
                not prefer_original or match["release_rank"] == 0 or index == len(passes) - 1
            ):
                return match
    if unavailable and report_unavailable:
        raise CatalogUnavailable(f"MusicBrainz lookup could not finish ({unavailable})")
    return None


def _catalog_title(value: str) -> str:
    value = re.sub(r"[([]feat\.?[^)\]]*[)\]]", "", value, flags=re.I)
    value = re.sub(r"[([](?:radio edit|short edit)[)\]]", "", value, flags=re.I)
    value = re.sub(r"(?:[([]|\s[-–]\s)(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?[)\]]?", "", value, flags=re.I)
    return _match_key(value)


def _preserve_remaster_title(found: str, requested: str) -> str:
    if (re.search(r"\bremaster(?:ed)?\b", requested, re.I)
            and not re.search(r"\bremaster(?:ed)?\b", found, re.I)
            and _catalog_title(found) == _catalog_title(requested)):
        return requested
    return found


def select_itunes_recording(rows: list[dict], artist: str, title: str, duration: float) -> Optional[dict]:
    """Identify the audio, then group compatible edits under the original album.

    Album preference never substitutes the recording's identity or duration.
    """
    if not artist or not title or not duration:
        return None
    candidates = []
    originals = []
    requested_variants = _variants(title)
    for row in rows:
        name = str(row.get("trackName") or "")
        album = str(row.get("collectionName") or "")
        if _artist_key(str(row.get("artistName") or "")) != _artist_key(artist):
            continue
        if _catalog_title(name) != _catalog_title(title) or not album:
            continue
        variants = _variants(name)
        length = float(row.get("trackTimeMillis") or 0) / 1000
        delta = abs(length - duration)
        album_artist = str(row.get("collectionArtistName") or row.get("artistName") or "")
        rank = _release_rank(album, album_artist, artist)
        if row.get("collectionArtistId") and row.get("artistId") and row['collectionArtistId'] != row['artistId']:
            rank = 2
        score = (rank, int(_expanded_release(album)), str(row.get("releaseDate") or "9999"), delta)
        if length and rank == 0 and not variants and delta <= max(45, min(90, duration * .25)):
            originals.append((score, row))
        if variants != requested_variants and not (not requested_variants and variants <= {"radio edit", "short edit"}):
            continue
        if not length or delta > max(10, min(20, duration * .06)):
            continue
        candidates.append((score, row))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    row = candidates[0][1]
    group = row
    if _variants(row['trackName']) <= {'radio edit', 'short edit'} and originals:
        originals.sort(key=lambda item: item[0])
        group = originals[0][1]
    return {"artist": row["artistName"], "recording_title": _preserve_remaster_title(row["trackName"], title), "album": group["collectionName"],
            "album_artist": group.get('collectionArtistName') or group["artistName"], "release_mbid": "", "recording_mbid": "",
            "match_kind": "itunes", "duration_seconds": row["trackTimeMillis"] / 1000,
            "release_date": str(group.get("releaseDate") or "")[:10],
            "release_rank": candidates[0][0][0] if group is row else originals[0][0][0],
            "album_grouped": group is not row, "artwork_url": group.get("artworkUrl100") or "",
            "genre": str(row.get("primaryGenreName") or ""),
            # Track positions belong to the matched edition, not a regrouped edit.
            "track": "/".join(str(row.get(key) or 0) for key in ("trackNumber", "trackCount")) if group is row and row.get("trackNumber") else "",
            "disc": "/".join(str(row.get(key) or 0) for key in ("discNumber", "discCount")) if group is row and row.get("discNumber") else ""}


async def _itunes_metadata(artist: str, title: str, duration: float) -> Optional[dict]:
    if not artist or not title or not duration:
        return None
    try:
        from app.services.music import catalog

        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
            rows = await catalog.itunes_rows(client, f"{artist} {title}", "song", 50)
        return select_itunes_recording(rows, artist, title, duration)
    except (ValueError, TypeError):
        return None


async def _deezer_metadata(artist: str, title: str, duration: float) -> Optional[dict]:
    if not artist or not title or not duration:
        return None
    from app.services.music import catalog

    async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
        rows = await catalog.deezer_rows(client, f"{artist} {title}", 20)
    candidates = []
    for row in rows:
        credit, album = row.get("artist"), row.get("album")
        length = row.get("duration")
        if not isinstance(credit, dict) or not isinstance(album, dict) or not isinstance(length, (int, float)):
            continue
        candidates.append({
            "artistName": credit.get("name") or "", "trackName": row.get("title") or "",
            "collectionName": album.get("title") or "", "trackTimeMillis": length * 1000,
            "artworkUrl100": album.get("cover_xl") or album.get("cover_big") or "",
        })
    match = select_itunes_recording(candidates, artist, title, duration)
    if match:
        match["match_kind"] = "deezer"
    return match


async def recording_artwork(match: Optional[dict]) -> Optional[bytes]:
    """Use artwork returned with the verified release before searching again."""
    url = (match or {}).get("artwork_url") or ""
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        return None
    if parts.hostname.endswith(".mzstatic.com"):
        url = _hires_itunes_art_url(url)
    elif not parts.hostname.endswith(".dzcdn.net"):
        return None
    try:
        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                if response.headers.get("content-type", "").split(";")[0] not in {"image/jpeg", "image/png"}:
                    return None
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > 12_000_000:
                        return None
        if data.startswith((b"\xff\xd8", b"\x89PNG")):
            return bytes(data)
    except (httpx.HTTPError, ValueError):
        pass
    return None


def _duration(path: Path) -> float:
    try:
        from mutagen import File
        return float(getattr(getattr(File(path), "info", None), "length", 0) or 0)
    except Exception:
        return 0


def _write_tags(path: Path, artist: str, title: str, album: str) -> bool:
    """Write artist/title/album into the file's container tags. Existing
    tags are replaced for the fields supplied (empty strings are skipped)."""
    suffix = path.suffix.lower()
    try:
        if suffix == ".mp3":
            from mutagen.id3 import ID3, TIT2, TPE1, TALB, ID3NoHeaderError
            try:
                tags = ID3(str(path))
            except ID3NoHeaderError:
                tags = ID3()
            if title:
                tags["TIT2"] = TIT2(encoding=3, text=title)
            if artist:
                tags["TPE1"] = TPE1(encoding=3, text=artist)
            if album:
                tags["TALB"] = TALB(encoding=3, text=album)
            tags.save(str(path))
        elif suffix == ".m4a":
            from mutagen.mp4 import MP4
            audio = MP4(str(path))
            if title:
                audio["\xa9nam"] = [title]
            if artist:
                audio["\xa9ART"] = [artist]
            if album:
                audio["\xa9alb"] = [album]
            audio.save()
        elif suffix == ".flac":
            from mutagen.flac import FLAC
            audio = FLAC(str(path))
            if title:
                audio["title"] = title
            if artist:
                audio["artist"] = artist
            if album:
                audio["album"] = album
            audio.save()
        else:
            return False
        return True
    except Exception as e:
        logger.warning("write_tags failed for %s: %s", path.name, e)
        return False


async def _fetch_art(mbid: str) -> Optional[bytes]:
    """Fetch front cover art from Cover Art Archive."""
    url = _CAA_FRONT.format(mbid=mbid)
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT, follow_redirects=True) as client:
            r = await client.get(url)
            if r.status_code == 200:
                return r.content
    except Exception as e:
        logger.debug("Cover Art Archive fetch failed (%s): %s", mbid, e)
    return None


def _embed(path: Path, data: bytes) -> bool:
    """Write cover art into the mp3/m4a/flac, replacing any existing art."""
    suffix = path.suffix.lower()
    mime = "image/png" if data[:4] == b"\x89PNG" else "image/jpeg"
    try:
        if suffix == ".mp3":
            from mutagen.id3 import ID3, APIC
            from mutagen.mp3 import MP3
            audio = MP3(str(path), ID3=ID3)
            if audio.tags is None:
                audio.add_tags()
            audio.tags.delall("APIC")
            audio.tags.add(APIC(encoding=3, mime=mime, type=3, desc="Cover", data=data))
            audio.save()
        elif suffix == ".flac":
            from mutagen.flac import FLAC, Picture
            audio = FLAC(str(path))
            audio.clear_pictures()
            pic = Picture()
            pic.type = 3
            pic.mime = mime
            pic.data = data
            audio.add_picture(pic)
            audio.save()
        elif suffix == ".m4a":
            from mutagen.mp4 import MP4, MP4Cover
            audio = MP4(str(path))
            fmt = MP4Cover.FORMAT_PNG if mime == "image/png" else MP4Cover.FORMAT_JPEG
            audio["covr"] = [MP4Cover(data, imageformat=fmt)]
            audio.save()
        else:
            return False
        return True
    except Exception as e:
        logger.warning("embed failed for %s: %s", path.name, e)
        return False


async def write_cover_art(path: Path, data: bytes) -> bool:
    """Replace embedded cover art with caller-provided image bytes."""
    path = Path(path)
    if not data:
        return False
    return await asyncio.to_thread(_embed, path, data)


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _looks_like_match(result: dict, metadata: dict[str, str], *, album_query: bool) -> bool:
    artist = _norm(metadata.get("artist", ""))
    title = _norm(metadata.get("title", ""))
    album = _norm(metadata.get("album", ""))
    result_artist = _norm(result.get("artistName", ""))
    result_title = _norm(result.get("trackName", ""))
    result_album = _norm(result.get("collectionName", ""))

    if artist and result_artist and artist not in result_artist and result_artist not in artist:
        return False
    if album_query and album:
        return bool(result_album and (album in result_album or result_album in album))
    if title:
        return bool(result_title and (title in result_title or result_title in title))
    return bool(result.get("artworkUrl100"))


def _hires_itunes_art_url(url: str) -> str:
    return re.sub(r"/\d+x\d+bb\.(jpg|png)$", r"/1200x1200bb.\1", url or "")


def _public_http_url(url: str) -> bool:
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if host in {"localhost", "127.0.0.1", "::1"}:
        return False
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
                return False
    except Exception:
        return False
    return True


async def artwork_candidates(query: str, limit: int = 8) -> list[dict[str, str]]:
    """Search public artwork candidates that a user can manually review."""
    query = re.sub(r"\s+", " ", (query or "").strip())
    if not query:
        return []
    limit = max(1, min(int(limit or 8), 12))
    timeout = httpx.Timeout(_ARTWORK_TIMEOUT, connect=3.0)
    candidates: list[dict[str, str]] = []
    seen: set[str] = set()

    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        for entity in ("album", "song"):
            if len(candidates) >= limit:
                break
            try:
                r = await client.get(
                    _ITUNES_SEARCH,
                    params={"term": query, "media": "music", "entity": entity, "limit": str(limit)},
                )
                r.raise_for_status()
                results = r.json().get("results") or []
            except Exception as e:
                logger.debug("manual artwork search failed for %r entity=%s: %s", query, entity, e)
                continue

            for result in results:
                if len(candidates) >= limit:
                    break
                if not isinstance(result, dict):
                    continue
                raw_art = result.get("artworkUrl100") or ""
                image_url = _hires_itunes_art_url(raw_art)
                if not image_url or image_url in seen:
                    continue
                seen.add(image_url)
                track_title = (result.get("trackName") or "").strip()
                collection = (result.get("collectionName") or "").strip()
                title = collection or track_title
                artist = (result.get("artistName") or "").strip()
                candidates.append({
                    "id": hashlib.blake2s(image_url.encode("utf-8"), digest_size=8).hexdigest(),
                    "kind": entity,
                    "title": title or query,
                    "trackTitle": track_title,
                    "artist": artist,
                    "album": collection,
                    "source": "Apple Music",
                    "imageUrl": image_url,
                    "thumbUrl": raw_art or image_url,
                })
    return candidates


async def fetch_artwork_url(url: str, max_bytes: int = 12_000_000) -> tuple[bytes, str]:
    """Fetch a user-selected public image URL for manual embedding."""
    url = (url or "").strip()
    if not _public_http_url(url):
        raise ValueError("Use a public http or https image URL")
    timeout = httpx.Timeout(_ARTWORK_TIMEOUT, connect=3.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        r = await client.get(url)
        r.raise_for_status()
        if not _public_http_url(str(r.url)):
            raise ValueError("Artwork URL redirected to a private or unsupported address")
        content = r.content or b""
        if len(content) > max_bytes:
            raise ValueError("Artwork image is too large")
        content_type = (r.headers.get("content-type") or "").split(";", 1)[0].lower()
        is_jpeg = content.startswith(b"\xff\xd8")
        is_png = content.startswith(b"\x89PNG")
        if not (is_jpeg or is_png):
            raise ValueError("Use a JPEG or PNG artwork image")
        if content_type and content_type not in {"image/jpeg", "image/jpg", "image/png"}:
            raise ValueError("Use a JPEG or PNG artwork image")
        return content, "image/png" if is_png else "image/jpeg"


async def _itunes_lookup_artwork(metadata: dict[str, str]) -> tuple[Optional[bytes], str]:
    """Fetch non-YouTube artwork from iTunes Search using tight timeouts."""
    artist = metadata.get("artist", "").strip()
    title = metadata.get("title", "").strip()
    album = metadata.get("album", "").strip()
    queries: list[tuple[str, bool]] = []
    if artist and album:
        queries.append((f"{artist} {album}", True))
    if artist and title:
        queries.append((f"{artist} {title}", False))
    if title:
        queries.append((title, False))

    if not queries:
        return None, ""

    timeout = httpx.Timeout(_ARTWORK_TIMEOUT, connect=3.0)

    async def _lookup() -> tuple[Optional[bytes], str]:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            for term, album_query in queries:
                try:
                    r = await client.get(
                        _ITUNES_SEARCH,
                        params={"term": term, "media": "music", "entity": "song", "limit": "8"},
                    )
                    r.raise_for_status()
                    for result in (r.json().get("results") or []):
                        if not isinstance(result, dict) or not _looks_like_match(result, metadata, album_query=album_query):
                            continue
                        art_url = _hires_itunes_art_url(result.get("artworkUrl100") or "")
                        if not art_url:
                            continue
                        art = await client.get(art_url)
                        art.raise_for_status()
                        content_type = (art.headers.get("content-type") or "").lower()
                        if art.content and content_type.startswith("image/"):
                            return art.content, art_url
                except Exception as e:
                    logger.debug("iTunes artwork lookup failed for %r: %s", term, e)
        return None, ""

    try:
        return await asyncio.wait_for(_lookup(), timeout=_ARTWORK_TIMEOUT)
    except asyncio.TimeoutError:
        logger.warning("iTunes artwork lookup timed out for %s - %s", artist or "?", title or "?")
    except Exception as e:
        logger.warning("iTunes artwork lookup failed for %s - %s: %s", artist or "?", title or "?", e)
    return None, ""


async def ensure_cover_art(path: Path) -> bool:
    """
    Ensure an imported track has usable cover art.
    Returns True when embedded or sidecar artwork exists after the attempt.
    """
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False
    if has_cover_art(path):
        return True

    metadata = _read_audio_metadata(path)
    art, art_url = await _itunes_lookup_artwork(metadata)
    if not art and all(metadata.get(field) for field in ("artist", "title", "album")):
        from app.services.music.hires_art import album_art

        catalog = await album_art(metadata["artist"], metadata["title"], metadata["album"], "large")
        if catalog:
            art, _ = catalog
            art_url = "album catalog"
    if not art:
        logger.warning(
            "cover art unavailable after beets import for %s artist=%r title=%r album=%r",
            path.name, metadata.get("artist", ""), metadata.get("title", ""), metadata.get("album", ""),
        )
        return False

    ok = await asyncio.to_thread(_embed, path, art)
    if ok:
        logger.info("embedded fallback iTunes cover art for %s url=%s", path.name, art_url)
        return has_cover_art(path)
    return False


async def write_title_hint(path: Path, title_hint: str) -> bool:
    """
    Apply a user-cleaned title before a manual repair lookup.
    This gives MusicBrainz/iTunes a better identity than stale YouTube tags.
    """
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False
    clean = clean_youtube_title(title_hint) or title_hint.strip()
    if not clean:
        return False
    artist = ""
    title = clean
    if " - " in clean:
        artist, title = _split_artist_title(clean)
        artist = clean_youtube_title(artist)
        title = clean_youtube_title(title)
    return await asyncio.to_thread(_write_tags, path, artist, title, "")


async def write_album_hint(path: Path, album_hint: str) -> bool:
    """Update only the album tag while preserving artist/title."""
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False
    album = re.sub(r"\s+", " ", album_hint.strip())
    if not album:
        return False
    metadata = _read_audio_metadata(path)
    return await asyncio.to_thread(_write_tags, path, metadata.get("artist", ""), metadata.get("title", ""), album)


async def write_metadata_hints(path: Path, *, artist: str = "", title: str = "", album: str = "") -> bool:
    """Update supplied artist/title/album tags while preserving blank fields."""
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False
    current = _read_audio_metadata(path)
    clean_artist = clean_youtube_title(artist.strip()) if artist else current.get("artist", "")
    clean_title = clean_youtube_title(title.strip()) if title else current.get("title", "")
    clean_album = re.sub(r"\s+", " ", album.strip()) if album else current.get("album", "")
    if not any([clean_artist, clean_title, clean_album]):
        return False
    return await asyncio.to_thread(_write_tags, path, clean_artist, clean_title, clean_album)


async def prepare_youtube_audio(path: Path, *, artist: str = "", title: str = "",
                                album: str = "", isrc: str = "", album_library: "AlbumIndex | None" = None) -> dict:
    """Resolve safe catalogue tags and replace video artwork while still in staging."""
    source_artist, source_title = await asyncio.to_thread(_read_artist_title, path)
    source_tags = await asyncio.to_thread(_read_audio_metadata, path)
    # Older clients could store the entire typeahead query as an artist.
    # Such a hint cannot override the identity embedded by the source.
    hint_words, source_words = _match_key(artist), _match_key(source_title)
    if (source_words and hint_words not in {source_words, _match_key(source_artist)}
            and f" {source_words} " in f" {hint_words} "):
        artist = source_artist
    artist = artist or source_artist
    title = title or source_title
    source_version = canonicalize(title=source_tags["title"])["canonical_version"]
    if source_version and title and not canonicalize(title=title)["canonical_version"]:
        title = f"{title} ({source_version})"
    album = known_album(album) or known_album(source_tags["album"])
    result = {"artist": artist, "title": title, "album": album, "recording_mbid": "", "artwork": False}
    if not title or not path.is_file() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return result

    from app.services.music import audio_padding

    duration = await asyncio.to_thread(_duration, path)
    silent_tail = await asyncio.to_thread(audio_padding.trailing_padding, path, duration)
    match = await _mb_lookup(artist, title, album=album, duration=silent_tail or duration, isrc=isrc, prefer_original=True)
    if silent_tail:
        trimmed = await asyncio.to_thread(
            audio_padding.trim_confirmed, path, silent_tail, (match or {}).get("duration_seconds", 0), _duration,
        )
        if trimmed:
            logger.info("Removed %ds of catalog-confirmed silence from a staged music download", round(duration - silent_tail))
        else:
            match = await _mb_lookup(artist, title, album=album, duration=duration, isrc=isrc, prefer_original=True)
    if not match or match.get('release_rank', 0) > 0:
        duration = await asyncio.to_thread(_duration, path)
        fallback = await _itunes_metadata(artist, title, duration)
        if not fallback or fallback.get("release_rank", 0) > 0:
            deezer = await _deezer_metadata(artist, title, duration)
            if deezer and (not fallback or deezer["release_rank"] < fallback.get("release_rank", 0)):
                fallback = deezer
        if fallback and (not match or fallback['release_rank'] < match.get('release_rank', 0)):
            match = fallback
    if match:
        result.update(artist=match["artist"], title=match["recording_title"], album=match["album"] or album,
                      recording_mbid=match["recording_mbid"])
    group = None
    if album_library is not None:
        from app.services.music import album_groups

        current = await asyncio.to_thread(album_groups.read, path)
        if match and _album_identity(current.album) != _album_identity(match["album"]):
            # Provider tags may describe a compilation. Do not reuse its release
            # identifiers or date when a different release was verified.
            current = album_groups.AlbumTags(album=match["album"], album_artist=match.get("album_artist", ""))
        if album and not match and not current.release_mbid and not current.album_version:
            current = replace(current, album=album)
        group = album_groups.choose(current, artist, match, album_library, source=path)
        if group:
            await asyncio.to_thread(album_groups.write, path, group)
            result["album"] = group.album
        elif match and result["album"] and match.get("album_artist"):
            await asyncio.to_thread(album_groups.write, path, replace(
                current, album=result["album"], album_artist=match["album_artist"],
                release_date=match.get("release_date", current.release_date),
            ))
    await asyncio.to_thread(_write_tags, path, result["artist"], result["title"], result["album"])
    release_mbid = group.release_mbid if group else match["release_mbid"] if match else ""
    artwork = await _fetch_art(release_mbid) if release_mbid else None
    if not artwork and match and _album_identity(result["album"]) == _album_identity(match["album"]):
        artwork = await recording_artwork(match)
    if not artwork and result["artist"]:
        from app.services.music import hires_art
        cover = await hires_art.album_art(result["artist"], result["title"], result["album"], "large", wait=5)
        artwork = cover[0] if cover else None
    if not artwork and result["artist"]:
        artwork, _ = await _itunes_lookup_artwork(result)
    if artwork:
        result["artwork"] = await asyncio.to_thread(_embed, path, artwork)
    return result


async def tag_audio_file(path: Path) -> bool:
    return bool((await prepare_youtube_audio(path))["artwork"])
