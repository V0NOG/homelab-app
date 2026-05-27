"""
Post-download audio tagger.
Queries MusicBrainz for a release match, fetches cover art from the
Cover Art Archive, and embeds it into the file with mutagen.

Used for files that bypass beets (user-folder downloads and beets fallback).
"""
import asyncio
import logging
import re
from pathlib import Path
from typing import Optional

import httpx

from app.services.music.track_identity import clean_youtube_title, _split_artist_title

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


async def _mb_lookup(artist: str, title: str) -> Optional[str]:
    """Return a release MBID for the best MusicBrainz match."""
    if not title:
        return None

    parts = [f'recording:"{title}"']
    if artist:
        parts.append(f'artistname:"{artist}"')
    query = " AND ".join(parts)

    try:
        async with httpx.AsyncClient(headers=_HEADERS, timeout=_TIMEOUT) as client:
            r = await client.get(_MB_SEARCH, params={"query": query, "fmt": "json", "limit": "5"})
            r.raise_for_status()
            data = r.json()
    except Exception as e:
        logger.debug("MusicBrainz lookup failed: %s", e)
        return None

    for rec in data.get("recordings") or []:
        for release in rec.get("releases") or []:
            mbid = release.get("id")
            if mbid:
                return mbid
    return None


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


async def tag_audio_file(path: Path) -> bool:
    """
    Full pipeline: read tags → MusicBrainz lookup → Cover Art Archive fetch → embed.
    Returns True if cover art was successfully embedded.
    """
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False

    artist, title = _read_artist_title(path)
    if not title:
        logger.debug("tagger: no title for %s, skipping", path.name)
        return False

    logger.info("tagger: looking up '%s' – '%s'", artist or "?", title)
    mbid = await _mb_lookup(artist, title)
    if not mbid:
        logger.info("tagger: no MB match for '%s'", title)
        return False

    art = await _fetch_art(mbid)
    if not art:
        logger.info("tagger: no cover art in CAA for mbid=%s", mbid)
        return False

    ok = await asyncio.to_thread(_embed, path, art)
    if ok:
        logger.info("tagger: embedded cover art for '%s' (mbid=%s)", title, mbid)
    return ok
