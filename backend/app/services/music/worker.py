"""
Music request worker — asyncio background loop replacing download.sh.
Reads from inbox/, processes each request, moves to done/failed/retry.
"""
import asyncio
import csv
import io
import json
import logging
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Optional

from app.config import get_settings
from app.services.music import dedup, queue as mq, ytdlp
from app.services.music.tagger import tag_audio_file
from app.services.music.track_identity import clean_youtube_title

logger = logging.getLogger("music.worker")

_POLL_INTERVAL = 5  # seconds between inbox checks


async def start() -> asyncio.Task:
    """Start the worker background task. Returns the task."""
    return asyncio.create_task(_worker_loop(), name="music-worker")


# ── Helpers ───────────────────────────────────────────────────────────────────

def _mark_current(request_id: str, url: str) -> None:
    fp = mq._dirs()["base"] / "current.json"
    tmp = fp.with_suffix(".tmp")
    tmp.write_text(
        json.dumps({"request_id": request_id, "url": url, "started_at": time.time()}),
        encoding="utf-8",
    )
    tmp.replace(fp)


def _clear_current() -> None:
    fp = mq._dirs()["base"] / "current.json"
    try:
        fp.unlink(missing_ok=True)
    except Exception:
        pass


def _update_status(request_id: str, status: str, message: str = '',
                   imported_paths: Optional[list] = None) -> None:
    data = mq.read_status(request_id) or {}
    data.update({
        "request_id": request_id,
        "status": status,
        "message": message,
        "updated_at": time.time(),
    })
    if imported_paths is not None:
        data["imported_paths"] = imported_paths
    mq.write_status(request_id, data)


def _fix_permissions(path: Path) -> None:
    """Set 644 on files, 755 on directories."""
    try:
        if path.is_file():
            path.chmod(0o644)
            try:
                path.parent.chmod(0o755)
            except Exception:
                pass
        elif path.is_dir():
            for d in path.rglob("*"):
                try:
                    d.chmod(0o755 if d.is_dir() else 0o644)
                except Exception:
                    pass
    except Exception:
        pass


def _parse_request_fields(inbox_file: Path) -> dict:
    """Parse optional metadata lines from an inbox file."""
    fields: dict[str, str] = {}
    try:
        for line in inbox_file.read_text(encoding="utf-8").splitlines()[1:]:
            for key in ("TITLE", "USER_FOLDER", "NAV_USER", "FILENAME"):
                if line.startswith(f"{key}:"):
                    fields[key] = line[len(key) + 1:].strip()
    except Exception:
        pass
    return fields


def _safe_username(s: str) -> str:
    """Sanitize a Jellyfin/Navidrome username into a safe folder name."""
    s = s.strip().lower()
    s = re.sub(r"[^a-z0-9_\-]", "_", s)
    s = re.sub(r"_+", "_", s).strip("_")
    return s[:32]


def _beets_import(path: Path) -> tuple[bool, list[str]]:
    """
    Run beets import on the given path. Detects newly-imported files using
    a mtime marker. Returns (success, list_of_imported_paths).
    """
    settings = get_settings()
    cmd = [settings.musicreq_beets, "import", "-q", "-A", str(path)]
    marker_time = time.time() - 1  # 1s buffer before import starts

    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=120, check=False)
        if p.returncode != 0:
            logger.warning("beets import failed: %s", (p.stderr or p.stdout or "")[:300])
            return False, []

        # Find files created/modified after marker_time in the music library
        imported: list[str] = []
        music_dir = settings.final_music_dir
        if music_dir.exists():
            for f in music_dir.rglob("*"):
                try:
                    if f.is_file() and f.suffix.lower() in {".mp3", ".flac", ".m4a"} \
                            and f.stat().st_mtime >= marker_time:
                        imported.append(str(f))
                except Exception:
                    pass

        return True, imported

    except subprocess.TimeoutExpired:
        logger.warning("beets import timed out for %s", path)
        return False, []
    except Exception as e:
        logger.warning("beets import error: %s", e)
        return False, []


def _pick_next_request() -> Optional[tuple[str, Path]]:
    """Pick the oldest (or priority-ordered) .txt file from inbox."""
    inbox = mq._dirs()["inbox"]
    if not inbox.exists():
        return None

    priority_file = inbox / "priority.json"
    priority: list[str] = []
    try:
        if priority_file.exists():
            priority = json.loads(priority_file.read_text(encoding="utf-8"))
    except Exception:
        priority = []

    files = sorted(inbox.glob("*.txt"), key=lambda p: p.name)
    if not files:
        return None

    def sort_key(fp: Path) -> tuple:
        stem = fp.stem
        try:
            return (0, priority.index(stem), fp.name)
        except ValueError:
            return (1, 0, fp.name)

    files.sort(key=sort_key)
    fp = files[0]
    return fp.stem, fp


async def _process_url_request(request_id: str, inbox_file: Path) -> bool:
    """Download a single URL request. Returns True on success."""
    lines = inbox_file.read_text(encoding="utf-8").splitlines()
    url = lines[0].strip() if lines else ""
    if not url or not url.startswith("http"):
        _update_status(request_id, "FAILED", "No URL in request file")
        return False

    fields = _parse_request_fields(inbox_file)
    custom_title = fields.get("TITLE", "")
    nav_user = fields.get("NAV_USER", "")
    user_folder_raw = fields.get("USER_FOLDER", "")

    staging_dir = mq._dirs()["staging"] / request_id
    settings = get_settings()

    _update_status(request_id, "PROCESSING", f"Downloading: {url[:80]}")
    logger.info("Worker: downloading %s", url[:80])

    ok, err = await ytdlp.download(url, staging_dir)
    if not ok:
        _update_status(request_id, "FAILED", f"Download failed: {err[:200]}")
        logger.warning("Worker: download failed for %s: %s", request_id, err[:100])
        return False

    # Resolve destination: explicit folder > nav_user folder > beets library
    use_user_folder: Optional[Path] = None
    if user_folder_raw:
        p = Path(user_folder_raw)
        if p.is_dir():
            use_user_folder = p
    if use_user_folder is None and nav_user:
        safe = _safe_username(nav_user)
        if safe:
            use_user_folder = settings.user_media_root / safe
            use_user_folder.mkdir(parents=True, exist_ok=True)

    if use_user_folder is not None:
        # Copy to user folder, skipping beets
        _update_status(request_id, "PROCESSING", "Copying to user folder")
        imported_paths: list[str] = []
        for mp3 in staging_dir.rglob("*.mp3"):
            clean_name = clean_youtube_title(mp3.stem) or mp3.stem
            dest = use_user_folder / f"{clean_name}.mp3"
            try:
                shutil.copy2(str(mp3), str(dest))
                _fix_permissions(dest)
                imported_paths.append(str(dest))
                dedup.add_track("", clean_name, str(dest), "user_import")
            except Exception as e:
                logger.warning("Worker: copy to user folder failed: %s", e)
                continue
            await tag_audio_file(dest)

        if imported_paths:
            _update_status(request_id, "DONE", "Imported to user folder", imported_paths=imported_paths)
            logger.info("Worker: completed %s (user folder)", request_id)
            return True
        else:
            _update_status(request_id, "FAILED", "Failed to copy to user folder")
            return False

    # Standard beets import
    _update_status(request_id, "PROCESSING", "Importing to library")
    beets_ok, imported_paths = await asyncio.to_thread(_beets_import, staging_dir)

    if not beets_ok:
        # Fallback: move mp3s to music dir manually (shutil.move works cross-device)
        dest = settings.final_music_dir / request_id
        dest.mkdir(parents=True, exist_ok=True)
        imported_paths = []
        for f in staging_dir.rglob("*.mp3"):
            try:
                target = dest / f.name
                shutil.move(str(f), str(target))
                _fix_permissions(target)
                imported_paths.append(str(target))
                await tag_audio_file(target)
            except Exception as e:
                logger.warning("Worker: fallback move failed %s: %s", f.name, e)

    for p in imported_paths:
        _fix_permissions(Path(p))
        title = Path(p).stem
        dedup.add_track("", custom_title or title, p, "import")

    if not imported_paths:
        _update_status(request_id, "FAILED", "No files imported — beets and fallback both failed")
        logger.warning("Worker: no files imported for %s", request_id)
        return False
    _update_status(request_id, "DONE", "Import complete", imported_paths=imported_paths)
    logger.info("Worker: completed %s", request_id)
    return True


async def _process_csv_request(request_id: str, inbox_file: Path) -> bool:
    """Process a CSV batch request. Returns True on success."""
    content = inbox_file.read_text(encoding="utf-8").strip()
    # Format: CSV:path:playlist_name
    parts = content.split(":", 2)
    if len(parts) < 2 or parts[0] != "CSV":
        _update_status(request_id, "FAILED", "Malformed CSV request")
        return False

    csv_path = Path(parts[1])
    playlist_name = parts[2].strip() if len(parts) > 2 else "Imported Playlist"

    if not csv_path.exists():
        _update_status(request_id, "FAILED", f"CSV file not found: {csv_path}")
        return False

    try:
        text = csv_path.read_text(encoding="utf-8", errors="replace")
        reader = csv.DictReader(io.StringIO(text))
        tracks = []
        for row in reader:
            artist = (row.get("artist") or row.get("Artist") or "").strip()
            title = (row.get("title") or row.get("Title") or row.get("track") or "").strip()
            if title:
                tracks.append((artist, title))
    except Exception as e:
        _update_status(request_id, "FAILED", f"CSV parse error: {e}")
        return False

    if not tracks:
        _update_status(request_id, "FAILED", "No tracks found in CSV")
        return False

    logger.info("Worker: processing CSV %s with %d tracks", request_id, len(tracks))
    _update_status(request_id, "PROCESSING", f"Processing {len(tracks)} tracks from CSV")

    succeeded = 0
    failed_tracks = []
    staging_dir = mq._dirs()["staging"] / request_id

    for artist, title in tracks:
        query = f"{artist} {title} explicit" if artist else f"{title} explicit"
        results = await ytdlp.search(query, limit=1)
        if not results:
            failed_tracks.append(f"{artist} - {title}" if artist else title)
            continue

        url = results[0]["url"]
        track_staging = staging_dir / mq._safe_filename(f"{artist}_{title}"[:60])

        ok, err = await ytdlp.download(url, track_staging)
        if ok:
            await asyncio.to_thread(_beets_import, track_staging)
            # Record in dedup index
            for mp3 in track_staging.rglob("*.mp3"):
                dedup.add_track(artist, title, str(mp3), "csv_import")
            succeeded += 1
        else:
            failed_tracks.append(f"{artist} - {title}")

    msg = f"{succeeded}/{len(tracks)} tracks downloaded"
    if failed_tracks:
        msg += f". Failed: {', '.join(failed_tracks[:5])}"

    status = "DONE" if succeeded > 0 else "FAILED"
    _update_status(request_id, status, msg)
    logger.info("Worker: CSV %s complete — %s", request_id, msg)

    # Create Navidrome playlist if credentials were saved alongside the CSV
    cred_fp = mq._dirs()["uploads"] / f"{request_id}.nav.json"
    if cred_fp.exists() and succeeded > 0:
        try:
            creds = json.loads(cred_fp.read_text(encoding="utf-8"))
            nav_user = creds.get("nav_user", "")
            nav_pass = creds.get("nav_pass", "")
            if nav_user and nav_pass:
                from app.services.media import navidrome as nav
                pl_id = await nav.create_playlist(playlist_name, user=nav_user, password=nav_pass)
                if pl_id:
                    logger.info("Worker: created Navidrome playlist %r (id=%s)", playlist_name, pl_id)
        except Exception as e:
            logger.warning("Worker: Navidrome playlist creation failed: %s", e)
        finally:
            try:
                cred_fp.unlink(missing_ok=True)
            except Exception:
                pass

    return succeeded > 0


async def _process_request(request_id: str, inbox_file: Path) -> None:
    d = mq._dirs()
    try:
        _mark_current(request_id, inbox_file.read_text(encoding="utf-8").splitlines()[0])

        content = inbox_file.read_text(encoding="utf-8").strip()
        if content.startswith("CSV:"):
            success = await _process_csv_request(request_id, inbox_file)
        else:
            success = await _process_url_request(request_id, inbox_file)

        if success:
            d["done"].mkdir(parents=True, exist_ok=True)
            inbox_file.replace(d["done"] / inbox_file.name)
        else:
            d["failed"].mkdir(parents=True, exist_ok=True)
            inbox_file.replace(d["failed"] / inbox_file.name)

    except Exception as e:
        logger.exception("Worker: unhandled error processing %s", request_id)
        _update_status(request_id, "FAILED", f"Internal error: {e}")
        try:
            d["failed"].mkdir(parents=True, exist_ok=True)
            if inbox_file.exists():
                inbox_file.replace(d["failed"] / inbox_file.name)
        except Exception:
            pass
    finally:
        _clear_current()


async def _worker_loop() -> None:
    logger.info("Music worker started")
    mq.ensure_dirs()

    # Rebuild dedup index on startup if stale
    try:
        await asyncio.to_thread(dedup.rebuild_index_if_needed)
    except Exception as e:
        logger.warning("Worker: index rebuild failed at startup: %s", e)

    while True:
        try:
            result = _pick_next_request()
            if result:
                request_id, inbox_file = result
                logger.info("Worker: picked up request %s", request_id)
                await _process_request(request_id, inbox_file)
            else:
                await asyncio.sleep(_POLL_INTERVAL)
        except asyncio.CancelledError:
            logger.info("Music worker stopping")
            break
        except Exception as e:
            logger.warning("Worker loop error: %s", e)
            await asyncio.sleep(_POLL_INTERVAL)
