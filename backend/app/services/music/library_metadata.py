"""Durable, resumable catalogue enrichment of the actual files Navidrome scans.

The web artwork cache is only a display cache. This worker verifies recordings,
embeds covers and tags, keeps original files, and requests a scan. Provider
failures leave existing bytes untouched and are retried; successful files never
need a provider again unless someone changes them.
"""
from __future__ import annotations

import asyncio
from contextlib import closing
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

from mutagen import File
from mutagen.id3 import APIC, TCON, TDRC, TPE2, TPOS, TRCK, TXXX
from mutagen.mp4 import MP4Cover, MP4FreeForm
from mutagen.flac import Picture

from app.config import get_settings
from app.services.music import tagger
from app.services.music.track_identity import canonicalize, known_album

logger = logging.getLogger("music.library_metadata")
FORMATS = {".mp3", ".flac", ".m4a"}
_GATE = asyncio.Lock()
_SCHEMA = 1


def state_dir() -> Path:
    return get_settings().app_user_data_dir / "_system" / "music-metadata"


def connect() -> sqlite3.Connection:
    folder = state_dir()
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "progress.sqlite3")
    db.execute("CREATE TABLE IF NOT EXISTS tracks (path TEXT PRIMARY KEY, revision TEXT, status TEXT, retry_at REAL, detail TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)")
    return db


def revision(path: Path) -> str:
    info = path.stat()
    return f"{_SCHEMA}:{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_nlink}"


def roots() -> list[Path]:
    settings = get_settings()
    values = [getattr(settings, name, None) for name in ("final_music_dir", "music_private_root")]
    folders = sorted({p.resolve() for p in values if p and p.is_dir()}, key=lambda p: len(p.parts))
    return [folder for folder in folders if not any(folder != parent and folder.is_relative_to(parent) for parent in folders)]


def library_files(root: Path):
    # Do not descend through directory symlinks or temporary import/repair folders.
    for folder, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = sorted(name for name in dirs if not name.startswith('.') and not (Path(folder) / name).is_symlink())
        for name in sorted(names):
            path = Path(folder) / name
            if path.suffix.lower() in FORMATS and not path.is_symlink() and path.is_file():
                yield path


def pending_batch(paths, limit: int) -> tuple[list[tuple[Path, str]], bool]:
    pending = []
    with closing(connect()) as db:
        for _ in range(128):
            if len(pending) >= limit:
                break
            path = next(paths, None)
            if path is None:
                return pending, True
            try:
                before = revision(path)
            except OSError:
                continue
            saved = db.execute("SELECT revision,status,retry_at FROM tracks WHERE path=?", (str(path),)).fetchone()
            if saved and saved[0] == before and (saved[1] == 'done' or saved[2] > time.time()):
                continue
            pending.append((path, before))
    return pending, False


async def pending_tracks(limit: int):
    if limit <= 0:
        return
    remaining = limit
    for root in await asyncio.to_thread(roots):
        paths = library_files(root)
        exhausted = False
        while remaining and not exhausted:
            batch, exhausted = await asyncio.to_thread(pending_batch, paths, remaining)
            for path, before in batch:
                yield root, path, before
                remaining -= 1
        if not remaining:
            break


def valid_artwork(data: bytes | None) -> bytes | None:
    if not data or len(data) > 12_000_000:
        return None
    probe, decoder = shutil.which('ffprobe'), shutil.which('ffmpeg')
    if not probe or not decoder or not data.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8')):
        return None
    try:
        result = subprocess.run([probe, '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                 'stream=width,height,codec_name', '-of', 'json', '-i', 'pipe:0'],
                                input=data, capture_output=True, check=True, timeout=10)
        stream = json.loads(result.stdout)['streams'][0]
        width, height = int(stream['width']), int(stream['height'])
        if stream['codec_name'] not in {'png', 'mjpeg'} or min(width, height) < 200 or width * height > 40_000_000:
            return None
        subprocess.run([decoder, '-v', 'error', '-xerror', '-threads', '1', '-max_pixels', '40000000',
                        '-i', 'pipe:0', '-frames:v', '1', '-f', 'null', '-'],
                       input=data, capture_output=True, check=True, timeout=10)
        return data
    except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
        return None


def extra_tags(match: dict) -> dict[str, str]:
    # Only fields supplied by a matched recording/release. Never invent track
    # numbers, lyrics, genres, credits or release dates from a different edition.
    return {key: str(match.get(key) or "").strip() for key in
            ("album_artist", "release_date", "recording_mbid", "release_mbid", "genre", "track", "disc") if match.get(key)}


def write_extras(path: Path, values: dict[str, str]) -> None:
    audio = File(path)
    if audio is None:
        raise OSError("Cannot read audio tags")
    if audio.tags is None:
        audio.add_tags()
    keys = {
        ".mp3": {"album_artist": "TPE2", "release_date": "TDRC", "recording_mbid": "TXXX:MusicBrainz Track Id", "release_mbid": "TXXX:MusicBrainz Album Id", "genre": "TCON", "track": "TRCK", "disc": "TPOS"},
        ".flac": {"album_artist": "albumartist", "release_date": "date", "recording_mbid": "musicbrainz_trackid", "release_mbid": "musicbrainz_albumid", "genre": "genre", "track": "tracknumber", "disc": "discnumber"},
        ".m4a": {"album_artist": "aART", "release_date": "©day", "recording_mbid": "----:com.apple.iTunes:MusicBrainz Track Id", "release_mbid": "----:com.apple.iTunes:MusicBrainz Album Id", "genre": "©gen", "track": "trkn", "disc": "disk"},
    }[path.suffix.lower()]
    for field, value in values.items():
        key = keys[field]
        if path.suffix.lower() == ".mp3":
            frame = {"TPE2": TPE2, "TDRC": TDRC, "TCON": TCON, "TRCK": TRCK, "TPOS": TPOS}.get(key)
            audio.tags[key] = frame(encoding=3, text=value) if frame else TXXX(encoding=3, desc=key.split(':', 1)[1], text=value)
        elif path.suffix.lower() == ".m4a" and key in {"trkn", "disk"}:
            number, _, total = value.partition("/")
            audio.tags[key] = [(int(number), int(total or 0))]
        elif key.startswith("----:"):
            audio.tags[key] = [MP4FreeForm(value.encode())]
        else:
            audio.tags[key] = [value]
    audio.save()


def embed_front(path: Path, data: bytes) -> None:
    """Replace the front cover while retaining back covers and other pictures."""
    audio = File(path)
    if audio is None:
        raise OSError('Cannot open audio artwork')
    if audio.tags is None:
        audio.add_tags()
    png = data.startswith(b'\x89PNG')
    if path.suffix.lower() == '.mp3':
        for image in audio.tags.getall('APIC'):
            if image.type == 3:
                del audio.tags[image.HashKey]
        descriptions = {image.desc for image in audio.tags.getall('APIC')}
        desc = 'Atrium front cover'
        while desc in descriptions:
            desc += ' '
        audio.tags.add(APIC(encoding=3, mime='image/png' if png else 'image/jpeg', type=3, desc=desc, data=data))
    elif path.suffix.lower() == '.flac':
        retained = [image for image in audio.pictures if image.type != 3]
        audio.clear_pictures()
        for image in retained:
            audio.add_picture(image)
        image = Picture(); image.type = 3; image.mime = 'image/png' if png else 'image/jpeg'; image.data = data
        audio.add_picture(image)
    else:
        secondary = list(audio.get('covr') or [])[1:]
        audio['covr'] = [MP4Cover(data, imageformat=MP4Cover.FORMAT_PNG if png else MP4Cover.FORMAT_JPEG), *secondary]
    audio.save()


def content_matches(path: Path, metadata: dict, match: dict, artwork: bytes | None) -> bool:
    if tagger._read_audio_metadata(path) != metadata:
        return False
    audio = File(path)
    if audio is None or audio.tags is None:
        return False
    keys = {
        '.mp3': ('TPE2', 'TDRC', 'TXXX:MusicBrainz Track Id', 'TXXX:MusicBrainz Album Id', 'TCON', 'TRCK', 'TPOS'),
        '.flac': ('albumartist', 'date', 'musicbrainz_trackid', 'musicbrainz_albumid', 'genre', 'tracknumber', 'discnumber'),
        '.m4a': ('aART', '©day', '----:com.apple.iTunes:MusicBrainz Track Id', '----:com.apple.iTunes:MusicBrainz Album Id', '©gen', 'trkn', 'disk'),
    }[path.suffix.lower()]
    for field, key in zip(('album_artist', 'release_date', 'recording_mbid', 'release_mbid', 'genre', 'track', 'disc'), keys):
        if field not in extra_tags(match):
            continue
        values = getattr(audio.tags.get(key), 'text', None) or audio.tags.get(key) or ['']
        value = values[0] if isinstance(values, (list, tuple)) else values
        value = '/'.join(str(part) for part in value) if isinstance(value, tuple) else value
        value = value.decode() if isinstance(value, bytes) else str(value)
        if value != str(match[field]):
            return False
    if artwork:
        if path.suffix.lower() == '.mp3':
            covers = [pic.data for pic in audio.tags.getall('APIC') if pic.type == 3]
        elif path.suffix.lower() == '.flac':
            covers = [pic.data for pic in audio.pictures if pic.type == 3]
        else:
            covers = list(audio.get('covr') or [])
        if artwork not in covers:
            return False
    return True


def persist(path: Path, root: Path, expected: str, metadata: dict, match: dict, artwork: bytes | None) -> bool:
    """Copy-on-write even for shared hard links; never mutate a peer's inode.

    Each library pathname is repaired independently. Playback with an already
    open descriptor continues reading the old bytes. A concurrent user edit wins.
    """
    if path.is_symlink() or not path.resolve().is_relative_to(root) or revision(path) != expected:
        raise OSError("Track changed during catalogue lookup")
    if content_matches(path, metadata, match, artwork):
        return False
    with tempfile.TemporaryDirectory(prefix=".atrium-metadata-", dir=path.parent) as temporary:
        staged = Path(temporary) / path.name
        shutil.copy2(path, staged)
        if not tagger._write_tags(staged, metadata['artist'], metadata['title'], metadata['album']):
            raise OSError("Could not write catalogue tags")
        write_extras(staged, extra_tags(match))
        if artwork:
            embed_front(staged, artwork)
        if tagger._read_audio_metadata(staged) != metadata or (artwork and not tagger.has_embedded_cover(staged)):
            raise OSError("Written metadata could not be verified")
        # Mutagen rewrites tag padding, so compare meaningful content on retries
        # through the journal rather than treating a rewritten byte stream as new.
        with staged.open('rb') as source:
            os.fsync(source.fileno())
        if path.is_symlink() or revision(path) != expected:
            raise OSError("Track changed before replacement")
        root_key = hashlib.sha256(str(root).encode()).hexdigest()[:16]
        version = hashlib.sha256(expected.encode()).hexdigest()[:16]
        backup = state_dir() / "originals" / root_key / path.relative_to(root).parent / (path.name + '.' + version + '.original')
        backup.parent.mkdir(parents=True, exist_ok=True)
        try:
            with backup.open('xb') as output, path.open('rb') as source:
                shutil.copyfileobj(source, output)
                output.flush()
                os.fsync(output.fileno())
        except FileExistsError:
            # A previous interrupted run already retained this exact revision.
            with backup.open('rb') as retained, path.open('rb') as current:
                if hashlib.file_digest(retained, 'sha256').digest() != hashlib.file_digest(current, 'sha256').digest():
                    raise OSError("Original backup is incomplete")
        except OSError:
            backup.unlink(missing_ok=True)
            raise
        if path.is_symlink() or revision(path) != expected:
            raise OSError("Track changed after backup")
        os.replace(staged, path)
    return True


async def enrich(path: Path, root: Path, before_write=None) -> dict:
    expected = await asyncio.to_thread(revision, path)
    current = await asyncio.to_thread(tagger._read_audio_metadata, path)
    artist, title = await asyncio.to_thread(tagger._read_artist_title, path) if path.suffix.lower() == '.mp3' else (current['artist'], current['title'])
    # The video cleaner must not turn a live/remix recording into a studio one.
    version = canonicalize(title=current['title'])["canonical_version"]
    if version and not canonicalize(title=title)["canonical_version"]:
        title += f" ({version})"
    duration = await asyncio.to_thread(tagger._duration, path)
    if not artist or not title or duration <= 0:
        return {"status": "review", "reason": "Missing recording identity or duration"}
    try:
        match = await tagger._mb_lookup(artist, title, album=known_album(current['album']), duration=duration, report_unavailable=True)
    except tagger.CatalogUnavailable:
        match = None
    if not match:
        match = await tagger._itunes_metadata(artist, title, duration)
    if not match:
        match = await tagger._deezer_metadata(artist, title, duration)
    if not match:
        return {"status": "retry", "reason": "No verified catalogue match; original retained"}
    reference = float(match.get("duration_seconds") or 0)
    if not reference or abs(reference - duration) > max(10, min(20, duration * .06)):
        return {"status": "review", "reason": "Recording duration could not be verified"}
    # An existing tagged edition must not be silently replaced by a different
    # release. Exact identity can still correct capitalization and video suffixes.
    album = known_album(current['album'])
    if album and tagger._album_identity(album) != tagger._album_identity(match['album']):
        return {"status": "review", "reason": "Catalogue suggests a different album edition"}
    metadata = {"artist": match['artist'], "title": match['recording_title'], "album": match['album'] or album}
    artwork = await tagger._fetch_art(match['release_mbid']) if match.get('release_mbid') else None
    if not artwork:
        artwork = await tagger.recording_artwork(match)
    artwork = await asyncio.to_thread(valid_artwork, artwork)
    if not artwork:
        from app.services.music import hires_art
        found = await hires_art.album_art(metadata['artist'], metadata['title'], metadata['album'], 'large')
        artwork = await asyncio.to_thread(valid_artwork, found[0] if found else None)
    # Persist verified tags even if the artwork provider is temporarily down.
    # Existing art and every unrelated tag are retained by the container writer.
    if before_write:
        before_write()  # Persist recovery intent before replacing any audio bytes.
    changed = await asyncio.to_thread(persist, path, root, expected, metadata, match, artwork)
    return {"status": "done" if artwork else "retry", "updated": changed, "tags": metadata,
            "catalogue": extra_tags(match), "artwork": "embedded" if artwork else "retained"}


async def sync_once(limit: int = 12, *, pause: float = 3.1) -> dict[str, int | bool]:
    from app.services.media import navidrome
    async with _GATE:
        checked = updated = 0
        with closing(connect()) as db:
            async for root, path, before in pending_tracks(limit):
                try:
                    if checked and pause:
                        await asyncio.sleep(pause)
                    checked += 1
                    def prepare_scan():
                        db.execute("INSERT OR REPLACE INTO state VALUES ('scan_pending','1')")
                        db.commit()
                    result = await enrich(path, root, prepare_scan)
                    after = await asyncio.to_thread(revision, path)
                    updated += bool(result.get('updated'))
                    retry = time.time() + (30 * 86400 if result['status'] == 'review' else 6 * 3600)
                    db.execute("INSERT OR REPLACE INTO tracks VALUES (?,?,?,?,?)", (str(path), after, result['status'], retry, json.dumps(result)))
                    if result.get('updated'):
                        db.execute("INSERT OR REPLACE INTO state VALUES ('scan_pending','1')")
                    db.commit()
                except FileNotFoundError:
                    continue
                except Exception as exc:
                    logger.warning("Library metadata repair deferred: %s", type(exc).__name__)
                    db.execute("INSERT OR REPLACE INTO tracks VALUES (?,?,?,?,?)", (str(path), before, "retry", time.time() + 6 * 3600, json.dumps({"reason": type(exc).__name__})))
                    db.commit()
            pending = db.execute("SELECT value FROM state WHERE key='scan_pending'").fetchone()
            scanned = False
            if pending and pending[0] == '1':
                navidrome.invalidate_cover_cache()
                scanned = await navidrome.start_scan()
                if scanned:
                    from app.services import events
                    events.publish("music.changed", {"reason": "persistent-metadata"})
                    db.execute("INSERT OR REPLACE INTO state VALUES ('scan_pending','0')")
            db.commit()
            return {"checked": checked, "updated": updated, "scan_requested": scanned}


async def sync_loop() -> None:
    await asyncio.sleep(15)
    while True:
        try:
            if not getattr(get_settings(), "music_metadata_sync_enabled", False):
                await asyncio.sleep(60)
                continue
            result = await sync_once()
            if result['checked']:
                logger.info("Persistent library metadata: checked=%d updated=%d scan=%s", result['checked'], result['updated'], result['scan_requested'])
        except Exception:
            logger.exception("Persistent library metadata pass failed; will retry")
        await asyncio.sleep(60)
