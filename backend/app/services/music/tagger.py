"""
Post-download audio tagger.
Queries MusicBrainz for a release match, fetches cover art from the
Cover Art Archive, and embeds it into the file with mutagen.

Used for files that bypass beets (user-folder downloads and beets fallback).
"""
import asyncio
import logging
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
