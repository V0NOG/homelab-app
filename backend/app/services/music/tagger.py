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
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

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


async def _mb_lookup(artist: str, title: str) -> Optional[dict]:
    """Best MusicBrainz match as {recording_title, artist, album, release_mbid},
    or None if MB returned no usable recording with a release."""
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
        rec_title = (rec.get("title") or "").strip()
        # artist-credit is a list of {name, joinphrase, artist}; concatenate
        # names + joinphrases so collabs render correctly ("A feat. B").
        ac = rec.get("artist-credit") or []
        rec_artist = "".join(
            (item.get("name") or "") + (item.get("joinphrase") or "")
            for item in ac
        ).strip()
        for release in rec.get("releases") or []:
            release_mbid = release.get("id")
            if not release_mbid:
                continue
            return {
                "recording_title": rec_title or title,
                "artist": rec_artist or artist,
                "album": (release.get("title") or "").strip(),
                "release_mbid": release_mbid,
            }
    return None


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


async def tag_audio_file(path: Path) -> bool:
    """
    Full pipeline: parse current tags → MusicBrainz lookup → rewrite
    title/artist/album from the MB match + embed Cover Art Archive cover.
    Falls back to iTunes for cover art if MB has no match.
    Returns True when cover art ends up embedded.
    """
    if not path.exists() or path.suffix.lower() not in {".mp3", ".m4a", ".flac"}:
        return False

    artist, title = _read_artist_title(path)
    if not title:
        logger.debug("tagger: no title for %s, skipping", path.name)
        return False

    logger.info("tagger: looking up '%s' – '%s'", artist or "?", title)
    match = await _mb_lookup(artist, title)

    if match:
        wrote = await asyncio.to_thread(
            _write_tags, path,
            match["artist"], match["recording_title"], match["album"],
        )
        if wrote:
            logger.info(
                "tagger: rewrote tags for %s -> %r by %r on %r",
                path.name, match["recording_title"], match["artist"], match["album"],
            )
        art = await _fetch_art(match["release_mbid"])
        if art and await asyncio.to_thread(_embed, path, art):
            logger.info("tagger: embedded MB cover art for %s (mbid=%s)", path.name, match["release_mbid"])
            return True
        logger.debug("tagger: no CAA art for mbid=%s; trying iTunes", match["release_mbid"])
    else:
        logger.info("tagger: no MB match for '%s'", title)

    metadata = _read_audio_metadata(path)
    art_itunes, art_url = await _itunes_lookup_artwork(metadata)
    if art_itunes and await asyncio.to_thread(_embed, path, art_itunes):
        logger.info("tagger: embedded iTunes cover art for %s url=%s", path.name, art_url)
        return True
    return False
