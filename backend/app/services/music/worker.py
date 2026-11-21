"""
Music request worker — asyncio background loop replacing download.sh.
Reads from inbox/, processes each request, moves to done/failed/retry.
"""
import asyncio
import json
import logging
import os
import tempfile
import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import get_settings
from app.services.music import album_groups, csv_import, dedup, personal_library, queue as mq, recommendations as recs, slskd, ytdlp
from app.services.music.providers import get_provider_display_name
from app.services.music.tagger import ensure_cover_art, prepare_youtube_audio, tag_audio_file, write_title_hint
from app.services.music.track_identity import canonicalize, clean_youtube_title

logger = logging.getLogger("music.worker")

_POLL_INTERVAL = 5  # seconds between inbox checks
_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}
_TAG_REPAIR_EXTS = {".mp3", ".flac", ".m4a"}


@dataclass
class BeetsImportResult:
    ok: bool
    imported_paths: list[str]
    mode: str
    skipped: bool = False
    message: str = ""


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
                   imported_paths: Optional[list] = None,
                   beets_status: Optional[str] = None,
                   extra: Optional[dict] = None) -> None:
    data = mq.read_status(request_id) or {}
    data.update({
        "request_id": request_id,
        "status": status,
        "message": message,
        "updated_at": time.time(),
    })
    if imported_paths is not None:
        data["imported_paths"] = imported_paths
    if extra:
        data.update(extra)
    provider = (data.get("provider") or "youtube").strip() or "youtube"
    data.setdefault("provider", provider)
    data.setdefault("providerDisplayName", get_provider_display_name(provider))
    source_url = data.get("url") or ""
    data.setdefault("sourceType", "csv" if source_url.startswith("CSV:") else ("url" if source_url else ""))
    data.setdefault("sourceUrl", data.get("url") or "")
    data.setdefault("coverArtAvailable", False)
    data.setdefault("coverArtUrl", "")
    if beets_status is not None:
        data["beetsStatus"] = beets_status
    else:
        data.setdefault("beetsStatus", "")
    data["previewAvailable"] = bool(mq.preview_audio_path(request_id, data))
    mq.write_status(request_id, data)
    try:
        from app.services import events
        events.publish("queue.changed", {"source": "music", "id": request_id, "status": status, "reason": "worker_status"})
    except Exception:
        pass
    logger.info("Worker: status metadata updated id=%s provider=%s preview=%s", request_id, provider, data["previewAvailable"])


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
            for key in (
                "TITLE", "USER_FOLDER", "NAV_USER", "FILENAME", "PROVIDER",
                "SLSKD_SOURCE_REF", "SLSKD_USERNAME", "SLSKD_FILENAME",
            ):
                if line.startswith(f"{key}:"):
                    fields[key] = line[len(key) + 1:].strip()
    except Exception:
        pass
    return fields


def _request_file_for_id(request_id: str) -> Path | None:
    dirs = mq._dirs()
    for name in ("inbox", "failed", "retry", "done"):
        fp = dirs[name] / f"{request_id}.txt"
        if fp.exists():
            return fp
    return None


def _update_request_title(request_file: Path, title: str) -> None:
    title = clean_youtube_title(title) or title.strip()
    if not title:
        return
    lines = request_file.read_text(encoding="utf-8").splitlines()
    out = []
    replaced = False
    for line in lines:
      if line.startswith("TITLE:"):
          out.append(f"TITLE:{title}")
          replaced = True
      else:
          out.append(line)
    if not replaced:
        out.append(f"TITLE:{title}")
    request_file.write_text("\n".join(out) + "\n", encoding="utf-8")


def _safe_username(s: str) -> str:
    """Sanitize a Jellyfin/Navidrome username into a safe folder name."""
    s = s.strip().lower()
    s = re.sub(r"[^a-z0-9_\-]", "_", s)
    s = re.sub(r"_+", "_", s).strip("_")
    return s[:32]


def _beets_mode() -> str:
    settings = get_settings()
    return "autotag" if settings.music_beets_autotag else "no_autotag"


def _beets_status_for_mode() -> str:
    return "importing_autotag" if _beets_mode() == "autotag" else "importing_no_autotag"


async def _trigger_navidrome_scan(request_id: str) -> bool:
    try:
        from app.services.media import navidrome as nav
        ok = await nav.start_scan()
        current = mq.read_status(request_id) or {}
        _update_status(
            request_id,
            str(current.get("status") or "DONE"),
            str(current.get("message") or "Import complete"),
            extra={"navidromeScanStatus": "scan_requested" if ok else "scan_failed"},
        )
        return bool(ok)
    except Exception as e:
        logger.warning("Worker: Navidrome scan trigger failed for %s: %s", request_id, e)
        current = mq.read_status(request_id) or {}
        _update_status(
            request_id,
            str(current.get("status") or "DONE"),
            str(current.get("message") or "Import complete"),
            extra={"navidromeScanStatus": "scan_failed"},
        )
        return False


def _resolve_beet_bin() -> str:
    settings = get_settings()
    candidates = [
        settings.music_beet_bin,
        settings.musicreq_beets,
        shutil.which("beet") or "",
        "/home/von/.venvs/beets/bin/beet",
        "/usr/bin/beet",
        "/usr/local/bin/beet",
    ]
    for candidate in candidates:
        candidate = str(candidate or "").strip()
        if candidate and Path(candidate).is_file():
            return candidate
    raise FileNotFoundError("beet executable not found. Set MUSIC_BEET_BIN, MUSICREQ_BEETS, or install beets.")


def _build_beets_import_command(path: Path, *, singleton: bool = False) -> tuple[list[str], str]:
    settings = get_settings()
    mode = _beets_mode()
    cmd = [_resolve_beet_bin(), "import"]
    if settings.music_beets_quiet:
        cmd.append("-q")
    if not settings.music_beets_autotag:
        cmd.append("-A")
    if singleton:
        cmd.append("-s")
    cmd.append(str(path))
    return cmd, mode


def _beets_import(path: Path, *, singleton: bool = False) -> BeetsImportResult:
    """
    Run beets import on the given path. Detects newly-imported files using
    a mtime marker.
    """
    settings = get_settings()
    cmd, mode = _build_beets_import_command(path, singleton=singleton)

    if settings.music_beets_dry_run:
        logger.info(
            "beets import skipped: dry_run=true mode=%s quiet=%s autotag=%s singleton=%s path=%s",
            mode, settings.music_beets_quiet, settings.music_beets_autotag, singleton, path,
        )
        return BeetsImportResult(
            ok=False,
            imported_paths=[],
            mode=mode,
            skipped=True,
            message="Beets dry-run mode is enabled; no import was run.",
        )

    marker_time = time.time() - 1  # 1s buffer before import starts
    logger.info(
        "beets import starting mode=%s quiet=%s autotag=%s singleton=%s cmd=%s",
        mode, settings.music_beets_quiet, settings.music_beets_autotag, singleton,
        " ".join(["beet", "import"] + cmd[2:-1] + ["<staging_dir>"]),
    )

    try:
        p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120, check=False)
        if p.returncode != 0:
            details = (p.stderr or p.stdout or "").strip()
            logger.warning("beets import failed mode=%s singleton=%s exit=%s: %s", mode, singleton, p.returncode, details[:300])
            message = f"Beets import failed: {details[:200]}" if details else "Beets import failed: non-zero exit"
            return BeetsImportResult(False, [], mode, message=message)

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

        logger.info("beets import done mode=%s singleton=%s imported=%d", mode, singleton, len(imported))
        return BeetsImportResult(True, imported, mode)

    except subprocess.TimeoutExpired:
        logger.warning("beets import timed out for %s", path)
        return BeetsImportResult(False, [], mode, message="beets import timed out")
    except Exception as e:
        logger.warning("beets import error: %s", e)
        return BeetsImportResult(False, [], mode, message=str(e))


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


def _slskd_progress_complete(progress: dict) -> bool:
    try:
        percent = progress.get("downloadPercent")
        if percent not in (None, "") and float(percent) >= 100:
            return True
    except Exception:
        pass
    for key in ("bytesRemaining", "remainingBytes", "bytes_left", "remaining"):
        try:
            value = progress.get(key)
            if value not in (None, "") and int(value) == 0:
                return True
        except Exception:
            pass
    try:
        done = progress.get("downloadBytes")
        size = progress.get("downloadSize")
        if done not in (None, "") and size not in (None, "") and int(done) >= int(size) > 0:
            return True
    except Exception:
        pass
    return False


async def _tag_youtube_staging(staging_dir: Path, hints: dict,
                               album_library: album_groups.AlbumIndex) -> list[tuple[Path, dict]]:
    audio = [path for path in staging_dir.rglob("*") if path.is_file() and path.suffix.lower() in _TAG_REPAIR_EXTS]
    return [(path, await prepare_youtube_audio(
        path, artist=str(hints.get("artist") or ""), title=str(hints.get("track") or hints.get("title") or ""),
        album=str(hints.get("album") or ""), isrc=str(hints.get("isrc") or ""),
        album_library=album_library,
    )) for path in audio]


def _transfer_personal(path: Path, folder: Path, metadata: dict, source_id: str = "") -> Path:
    staging = mq._dirs()["staging"].resolve()
    if path.resolve().is_relative_to(staging):
        _fix_permissions(path)
    recording = metadata.get("recording_mbid")
    key = f"mb:{recording}" if recording else ""
    existing = dedup.recording_path(key, source_id)
    master = personal_library.share_identical_audio(existing or path)
    if (key or source_id) and not existing:
        master = personal_library.publish(master, folder.parent / "_recordings", key or source_id)
    target = personal_library.publish(master, folder, metadata.get("title", ""), metadata.get("artist", ""))
    dedup.remember_recording(master, key, source_id)
    dedup.add_track(metadata.get("artist", ""), metadata.get("title", "") or target.stem, str(target), "personal")
    return target


def _personal_source_id(video_id: str) -> str:
    return f"yt:{video_id}" if video_id else ""


async def _import_staged_audio(request_id: str, staging_dir: Path, fields: dict) -> bool:
    custom_title = fields.get("TITLE", "")
    provider = (fields.get("PROVIDER") or "youtube").strip() or "youtube"
    is_slskd = provider == slskd.PROVIDER_ID
    is_youtube = provider == "youtube"
    nav_user = fields.get("NAV_USER", "")
    user_folder_raw = fields.get("USER_FOLDER", "")
    # Soulseek keeps going through beets (already well-tagged at the source).
    # YouTube routes to the requester's user folder when nav_user is set,
    # where tag_audio_file cleans the title + embeds cover art.
    if is_slskd:
        nav_user = ""
        user_folder_raw = ""
    settings = get_settings()
    status = mq.read_status(request_id) or {}
    if personal_library.enabled() and not status.get("libraryUser"):
        # Requests restored from an older installation must not fall back to
        # the shared library while personal provisioning catches up.
        from app.services.music import personal_accounts
        from app.auth import jellyfin
        owner = str(status.get("nav_user") or nav_user).lower()
        users = await jellyfin.get_jellyfin_users()
        user = next((row for row in users if str(row.get("Name") or "").lower() == owner), None)
        if not user:
            raise ValueError("This older request has no verified personal music owner")
        account = await personal_accounts.provision(owner, user["Id"])
        status["libraryUser"] = account["username"]
        mq.write_status(request_id, status)
    personal = personal_library.folder_for(status.get("libraryUser") or "") if personal_library.enabled() else None
    use_user_folder: Optional[Path] = None
    if not personal:
        if user_folder_raw and Path(user_folder_raw).is_dir():
            use_user_folder = Path(user_folder_raw)
        if use_user_folder is None and nav_user:
            safe = _safe_username(nav_user)
            if safe:
                use_user_folder = settings.user_media_root / safe
                use_user_folder.mkdir(parents=True, exist_ok=True)
    tagged = []
    if is_youtube:
        root = personal or settings.final_music_dir
        extra_roots = (use_user_folder,) if use_user_folder and not use_user_folder.is_relative_to(root) else ()
        albums = await asyncio.to_thread(album_groups.AlbumIndex, root, *extra_roots)
        tagged = await _tag_youtube_staging(staging_dir, status.get("recommendation") or {}, albums)
    if personal:
        if not is_youtube:
            tagged = [(path, {"title": path.stem}) for path in staging_dir.rglob("*")
                      if path.is_file() and path.suffix.lower() in _AUDIO_EXTS]
        source_id = _personal_source_id(status.get("youtube_id") or "") if len(tagged) == 1 else ""
        paths = [str(await asyncio.to_thread(_transfer_personal, path, personal, metadata, source_id))
                 for path, metadata in tagged]
        if not paths:
            _update_status(request_id, "FAILED", "No audio files were ready to import")
            return False
        extra = {"navidromeScanStatus": "scan_pending"}
        if is_youtube:
            extra["coverArtAvailable"] = all(meta.get("artwork") for _, meta in tagged)
        _update_status(request_id, "DONE", "Imported to your music library", imported_paths=paths,
                       extra=extra)
        await _trigger_navidrome_scan(request_id)
        return True

    if use_user_folder is not None:
        # Copy to user folder, skipping beets
        _update_status(request_id, "PROCESSING", "Copying to user folder")
        imported_paths: list[str] = []
        for mp3, metadata in tagged:
            clean_name = clean_youtube_title(mp3.stem) or mp3.stem
            dest = use_user_folder / f"{clean_name}{mp3.suffix.lower()}"
            try:
                with tempfile.NamedTemporaryFile(dir=use_user_folder, prefix=".atrium-", suffix=".part", delete=False) as f:
                    pending = Path(f.name)
                try:
                    await asyncio.to_thread(shutil.copy2, mp3, pending)
                    _fix_permissions(pending)
                    os.replace(pending, dest)
                finally:
                    pending.unlink(missing_ok=True)
                imported_paths.append(str(dest))
                dedup.add_track(metadata.get("artist", ""), metadata.get("title") or clean_name, str(dest), "user_import")
            except Exception as e:
                logger.warning("Worker: copy to user folder failed: %s", e)

        if imported_paths:
            _update_status(
                request_id,
                "DONE",
                "Imported to user folder",
                imported_paths=imported_paths,
                extra={"navidromeScanStatus": "scan_pending"},
            )
            await _trigger_navidrome_scan(request_id)
            logger.info("Worker: completed %s (user folder)", request_id)
            return True
        else:
            _update_status(request_id, "FAILED", "Failed to copy to user folder")
            return False

    # Standard beets import
    _update_status(request_id, "PROCESSING", "Importing to library", beets_status=_beets_status_for_mode())
    if is_youtube:
        logger.info("Worker: YouTube beets import starting id=%s staging=%s", request_id, staging_dir)
    beets_result = await asyncio.to_thread(_beets_import, staging_dir, singleton=is_youtube)
    if is_youtube and beets_result.ok:
        logger.info("Worker: YouTube beets import done id=%s imported=%d", request_id, len(beets_result.imported_paths))
    beets_ok, imported_paths = beets_result.ok, beets_result.imported_paths

    if beets_result.skipped:
        _update_status(request_id, "FAILED", beets_result.message or "Beets import skipped", beets_status="failed")
        logger.warning("Worker: beets import skipped for %s mode=%s provider=%s", request_id, beets_result.mode, provider)
        return False

    fallback_used = False
    if not beets_ok:
        if is_slskd or (is_youtube and not settings.music_youtube_allow_fallback_import):
            _update_status(
                request_id,
                "FAILED",
                beets_result.message or "Beets import failed",
                beets_status="failed",
            )
            if is_youtube:
                logger.warning("Worker: YouTube beets import failed id=%s: %s", request_id, beets_result.message or "beets import failed")
            else:
                logger.warning("Worker: beets import failed for Soulseek request %s; fallback disabled", request_id)
            return False
        if is_youtube:
            logger.warning("Worker: YouTube beets import failed id=%s; explicit fallback enabled", request_id)
        fallback_used = True
        _update_status(request_id, "PROCESSING", "Beets import failed; using fallback", beets_status="fallback")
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
            except Exception as e:
                logger.warning("Worker: fallback move failed %s: %s", f.name, e)

    for p in imported_paths:
        imported_path = Path(p)
        _fix_permissions(imported_path)
        title = imported_path.stem
        dedup.add_track("", custom_title or title, p, "import")

    if not imported_paths:
        _update_status(request_id, "FAILED", "No files imported — beets and fallback both failed", beets_status="failed")
        logger.warning("Worker: no files imported for %s", request_id)
        return False
    cover_art_available = None
    if is_youtube and not fallback_used:
        cover_art_available = False
        for p in imported_paths:
            imported_path = Path(p)
            try:
                if await tag_audio_file(imported_path):
                    _fix_permissions(imported_path)
                    cover_art_available = True
            except Exception as e:
                logger.warning("Worker: YouTube metadata repair failed for %s: %s", p, e)
            try:
                if await ensure_cover_art(imported_path):
                    _fix_permissions(imported_path)
                    cover_art_available = True
            except Exception as e:
                logger.warning("Worker: cover art ensure failed for %s: %s", p, e)
    final_beets_status = "fallback" if fallback_used else "done"
    final_message = "Import complete (fallback)" if fallback_used else "Import complete"
    extra = {"navidromeScanStatus": "scan_pending"}
    if cover_art_available is not None:
        extra["coverArtAvailable"] = cover_art_available
    _update_status(request_id, "DONE", final_message, imported_paths=imported_paths, beets_status=final_beets_status, extra=extra)
    await _trigger_navidrome_scan(request_id)
    logger.info("Worker: completed %s", request_id)
    return True


def _safe_repair_stem(title: str) -> str:
    clean = clean_youtube_title(title) or title.strip()
    clean = re.sub(r'[\\/:*?"<>|]+', " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean[:120]


async def _repair_imported_audio(request_id: str, title: str = "") -> dict:
    """Repair already-imported files in place. This avoids duplicate imports
    when the worker has already moved the track into the Navidrome library."""
    status = mq.read_status(request_id) or {}
    imported = status.get("imported_paths") if isinstance(status.get("imported_paths"), list) else []
    paths = [Path(p) for p in imported if isinstance(p, str) and Path(p).is_file() and Path(p).suffix.lower() in _TAG_REPAIR_EXTS]
    if not paths:
        raise FileNotFoundError("No imported audio files found for this request")

    _update_status(request_id, "PROCESSING", "Manual repair: refreshing metadata and artwork", beets_status="repairing")
    safe_stem = _safe_repair_stem(title or status.get("requested_name") or status.get("title") or "")
    repaired_paths: list[str] = []
    cover_art_available = False

    for path in paths:
        target = path
        if safe_stem:
            candidate = path.with_name(f"{safe_stem}{path.suffix.lower()}")
            if candidate != path and not candidate.exists():
                try:
                    path.rename(candidate)
                    target = candidate
                except Exception as e:
                    logger.warning("Worker: repair rename failed for %s: %s", path, e)

        try:
            if safe_stem:
                await write_title_hint(target, safe_stem)
            if await tag_audio_file(target):
                cover_art_available = True
            if await ensure_cover_art(target):
                cover_art_available = True
            _fix_permissions(target)
            dedup.add_track("", safe_stem or target.stem, str(target), "repair")
            repaired_paths.append(str(target))
        except Exception as e:
            logger.warning("Worker: imported audio repair failed for %s: %s", target, e)

    if not repaired_paths:
        _update_status(request_id, "FAILED", "Manual repair could not update imported audio", beets_status="failed")
        return {"ok": False, "request_id": request_id, "status": "FAILED", "message": "Manual repair could not update imported audio"}

    clean_title = safe_stem or status.get("title") or ""
    extra = {
        "navidromeScanStatus": "scan_pending",
        "coverArtAvailable": cover_art_available or bool(status.get("coverArtAvailable")),
    }
    if clean_title:
        extra["title"] = clean_title
        extra["requested_name"] = clean_title
    _update_status(
        request_id,
        "DONE",
        "Metadata and artwork repair complete; waiting for Navidrome scan",
        imported_paths=repaired_paths,
        beets_status="repaired",
        extra=extra,
    )
    await _trigger_navidrome_scan(request_id)
    return {
        "ok": True,
        "request_id": request_id,
        "status": "DONE",
        "message": "Metadata and artwork repair complete",
        "imported_paths": repaired_paths,
    }


async def repair_request(request_id: str, *, title: str = "", rerun_beets: bool = True) -> dict:
    """Manual repair hook used by the API. Reuses the normal beets import path
    against the existing staging directory, and never downloads new media."""
    request_file = _request_file_for_id(request_id)
    if not request_file:
        raise FileNotFoundError("Music request not found")
    current = mq.read_current_processing()
    if current.get("request_id") == request_id:
        raise RuntimeError("This request is currently processing")
    if title.strip():
        _update_request_title(request_file, title)
        st = mq.read_status(request_id) or {}
        clean = clean_youtube_title(title) or title.strip()
        st["title"] = clean
        st["requested_name"] = clean
        mq.write_status(request_id, st)

    staging_dir = mq._dirs()["staging"] / request_id
    if not rerun_beets:
        scan_requested = await _trigger_navidrome_scan(request_id)
        return {
            "ok": True,
            "request_id": request_id,
            "message": "Metadata updated; waiting for Navidrome scan" if scan_requested else "Metadata updated",
            "navidromeScanRequested": bool(scan_requested),
        }
    if not staging_dir.exists():
        return await _repair_imported_audio(request_id, title)
    status = mq.read_status(request_id) or {}
    imported_paths = status.get("imported_paths") if isinstance(status.get("imported_paths"), list) else []
    has_imported_audio = any(
        isinstance(p, str) and Path(p).is_file() and Path(p).suffix.lower() in _TAG_REPAIR_EXTS
        for p in imported_paths
    )
    if (status.get("status") or "").upper() in ("DONE", "IMPORTED") and has_imported_audio:
        return await _repair_imported_audio(request_id, title)
    has_staged_audio = any(
        p.is_file() and p.suffix.lower() in _AUDIO_EXTS
        for p in staging_dir.rglob("*")
    )
    if not has_staged_audio:
        return await _repair_imported_audio(request_id, title)

    _update_status(request_id, "PROCESSING", "Manual repair: rerunning beets", beets_status=_beets_status_for_mode())
    fields = _parse_request_fields(request_file)
    ok = await _import_staged_audio(request_id, staging_dir, fields)
    final = mq.read_status(request_id) or {}
    return {
        "ok": bool(ok),
        "request_id": request_id,
        "status": final.get("status") or ("DONE" if ok else "FAILED"),
        "message": final.get("message") or "",
    }


async def _stage_slskd_download(request_id: str, fields: dict) -> bool:
    source_ref = fields.get("SLSKD_SOURCE_REF", "")
    try:
        ref = slskd.parse_source_ref(source_ref)
    except ValueError as e:
        _update_status(request_id, "FAILED", str(e))
        return False

    username = ref["username"]
    file = ref["file"]
    filename = file.get("filename") or fields.get("SLSKD_FILENAME", "")
    expected_size = file.get("size")
    expected_basename = slskd.basename_from_remote_path(filename)
    if not slskd.is_audio_filename(filename):
        _update_status(request_id, "FAILED", "Soulseek result is not a supported audio file")
        return False

    client = slskd.SlskdClient()
    staging_dir = mq._dirs()["staging"] / request_id
    staging_dir.mkdir(parents=True, exist_ok=True)

    _update_status(
        request_id,
        "PROCESSING",
        "Starting Soulseek download",
        extra={
            "downloadStatus": "starting",
            "sourceFilename": expected_basename,
            "sourceUsername": username,
        },
    )
    try:
        await client.enqueue_download(username, file)
        _update_status(request_id, "PROCESSING", "Waiting for Soulseek download", extra={"downloadStatus": "queued"})

        start = time.time()
        transfer = {}
        transfer_name = ""
        transfer_basename = ""
        last_disk_seen: tuple[str, int] | None = None
        stable_disk_checks = 0
        disk_completed = False
        while time.time() - start < 1800:
            transfer = await client.find_download(username, filename)
            state = ""
            if transfer:
                progress = slskd.transfer_progress(transfer)
                state = progress.get("downloadStatus") or ""
                transfer_name = slskd.transfer_filename(transfer) or transfer_name
                transfer_basename = slskd.basename_from_remote_path(transfer_name) if transfer_name else transfer_basename
                _update_status(request_id, "PROCESSING", "Downloading from Soulseek", extra=progress)
                progress_complete = _slskd_progress_complete(progress)
                if slskd.is_complete_state(state) or progress_complete:
                    logger.info(
                        "Worker: slskd transfer complete id=%s user=%s selected=%s transfer=%s size=%s state=%s",
                        request_id, username, expected_basename, transfer_basename or "-", expected_size or "-", state,
                    )
                    disk_candidate = client.locate_completed_file(
                        filename,
                        expected_size=expected_size,
                        alternate_filenames=[transfer_name],
                    )
                    if disk_candidate:
                        disk_completed = progress_complete and not slskd.is_complete_state(state)
                        break
                    logger.info(
                        "Worker: slskd complete but unmatched id=%s user=%s selected=%s transfer=%s size=%s found=false",
                        request_id, username, expected_basename, transfer_basename or "-", expected_size or "-",
                    )
                if slskd.is_failed_state(state):
                    raise RuntimeError(f"Soulseek transfer failed: {state}")

            expected_match = False
            alternates = [transfer_name] if transfer_name else []
            disk_candidate = client.locate_completed_file(filename, expected_size=expected_size, alternate_filenames=alternates)
            if disk_candidate:
                expected_match = bool(expected_size)
            else:
                disk_candidate = client.locate_completed_file(filename, alternate_filenames=alternates)
            if disk_candidate:
                try:
                    disk_key = (disk_candidate.name, disk_candidate.stat().st_size)
                    if expected_match or disk_key == last_disk_seen:
                        stable_disk_checks += 1
                    else:
                        stable_disk_checks = 1
                    last_disk_seen = disk_key
                    logger.info(
                        "Worker: slskd disk check id=%s user=%s selected=%s transfer=%s size=%s state=%s found=%s stable=%d",
                        request_id, username, expected_basename, transfer_basename or "-", expected_size or "-",
                        state or "unknown", disk_candidate.name, stable_disk_checks,
                    )
                    if expected_match or stable_disk_checks >= 2:
                        disk_completed = True
                        break
                except Exception:
                    pass
            else:
                logger.info(
                    "Worker: slskd poll id=%s user=%s selected=%s transfer=%s size=%s state=%s found=false",
                    request_id, username, expected_basename, transfer_basename or "-", expected_size or "-", state or "unknown",
                )
            await asyncio.sleep(5)
        else:
            raise TimeoutError("Soulseek transfer timed out")

        alternates = [transfer_name] if transfer_name else []
        src = (
            client.locate_completed_file(filename, expected_size=expected_size, alternate_filenames=alternates)
            or client.locate_completed_file(filename, alternate_filenames=alternates)
        )
        if not src:
            raise RuntimeError("Downloaded according to slskd, but completed file could not be matched in SLSKD_DOWNLOAD_DIR")
        if not slskd.is_audio_filename(src.name):
            raise RuntimeError("Completed Soulseek file is not a supported audio file")
        logger.info(
            "Worker: slskd staging id=%s user=%s selected=%s transfer=%s found=%s disk_fallback=%s",
            request_id, username, expected_basename, transfer_basename or "-", src.name, disk_completed,
        )

        target = staging_dir / Path(src.name).name
        if target.exists():
            target = staging_dir / f"{int(time.time())}_{target.name}"
        shutil.copy2(str(src), str(target))
        _fix_permissions(target)
        _update_status(
            request_id,
            "PROCESSING",
            "Soulseek download staged",
            extra={
                "downloadStatus": "staged",
                "downloadPercent": 100,
                "downloadBytes": target.stat().st_size,
                "downloadSize": target.stat().st_size,
            },
        )
        return True
    except Exception as e:
        _update_status(request_id, "FAILED", f"Soulseek download failed: {str(e)[:180]}", extra={"downloadStatus": "failed"})
        logger.warning("Worker: slskd download failed for %s: %s", request_id, str(e)[:160])
        return False


async def _process_url_request(request_id: str, inbox_file: Path) -> bool:
    """Download a single URL request. Returns True on success."""
    lines = inbox_file.read_text(encoding="utf-8").splitlines()
    url = lines[0].strip() if lines else ""

    fields = _parse_request_fields(inbox_file)
    provider = fields.get("PROVIDER", "youtube")
    staging_dir = mq._dirs()["staging"] / request_id

    status = mq.read_status(request_id) or {}
    request_identity = status.get("requestIdentity") if isinstance(status.get("requestIdentity"), dict) else {}
    request_meta = status.get("recommendation") if isinstance(status.get("recommendation"), dict) else {}
    identity_artist = str(request_meta.get("artist") or request_identity.get("clean_artist") or request_identity.get("canonical_artist") or "")
    identity_title = str(request_meta.get("track") or request_identity.get("clean_title") or request_identity.get("canonical_title") or fields.get("TITLE") or "")
    version = request_identity.get("canonical_version") or ""
    if version and not canonicalize(title=identity_title)["canonical_version"]:
        identity_title = f"{identity_title} ({version})"
    await asyncio.to_thread(dedup.rebuild_index_if_needed)
    duplicate = dedup.duplicate_lookup(artist=identity_artist, title=identity_title, raw=fields.get("TITLE", ""))
    matched_path = str(duplicate.get("matched_path") or "")
    if personal_library.enabled():
        folder = personal_library.folder_for(status.get("libraryUser") or "")
        source_id = _personal_source_id(status.get("youtube_id") or "")
        existing = await asyncio.to_thread(dedup.recording_path, source_id)
        if not existing and duplicate["status"] == "exact_duplicate" and identity_artist and matched_path and Path(matched_path).is_file():
            existing = Path(matched_path)
        if existing:
            path = await asyncio.to_thread(_transfer_personal, existing, folder,
                                           {"artist": identity_artist, "title": identity_title}, source_id)
            _update_status(request_id, "DONE", "Added existing recording to your library", imported_paths=[str(path)],
                           extra={"navidromeScanStatus": "scan_pending"})
            await _trigger_navidrome_scan(request_id)
            return True
    if not personal_library.enabled() and duplicate["status"] in ("exact_duplicate", "possible_duplicate") and (not matched_path or Path(matched_path).exists()):
        _update_status(request_id, "FAILED", "Duplicate blocked: this song is already in the music library")
        logger.info("Worker: duplicate blocked id=%s title=%s", request_id, identity_title)
        return False

    if provider == slskd.PROVIDER_ID:
        ok = await _stage_slskd_download(request_id, fields)
        if not ok:
            return False
        return await _import_staged_audio(request_id, staging_dir, fields)

    if not url or not url.startswith("http"):
        _update_status(request_id, "FAILED", "No URL in request file")
        return False

    _update_status(request_id, "PROCESSING", f"Downloading: {url[:80]}",
                   extra={"downloadStatus": "downloading", "downloadPercent": 0})
    logger.info("Worker: downloading %s provider=%s", url[:80], provider)

    ok, err = await ytdlp.download(url, staging_dir, key=request_id,
                                   on_progress=_progress_writer(request_id))
    if request_id in _STOP_REQUESTS:
        raise asyncio.CancelledError()
    if not ok:
        _update_status(request_id, "FAILED", f"Download failed: {err[:200]}")
        logger.warning("Worker: download failed for %s: %s", request_id, err[:100])
        return False

    logger.info("Worker: YouTube yt-dlp download complete id=%s staging=%s", request_id, staging_dir)
    return await _import_staged_audio(request_id, staging_dir, fields)


def _csv_track_label(track: dict) -> str:
    artist = str(track.get("artist") or "").strip()
    title = str(track.get("title") or "").strip()
    return f"{artist} - {title}" if artist else title


def _csv_download_enabled(track: dict) -> bool:
    return str(track.get("download", "1")).strip().lower() not in {"0", "false", "no", "off"}


async def _csv_source_match(track: dict):
    """Rank multiple YouTube candidates instead of trusting result number one."""
    artist = csv_import.primary_artist(track)
    title = str(track.get("title") or "").strip()
    album = str(track.get("album") or "").strip()
    query = " ".join(part for part in (artist, title, album) if part)
    results = await ytdlp.search(query, limit=8)
    wanted = recs.normalize_text(title)
    variants = re.compile(r"\b(?:remix|mashup|cover|karaoke|instrumental|sped up|slowed|nightcore|acoustic|live (?:at|from|version)|radio edit)\b")
    expected_variants = {match.group(0) for match in variants.finditer(wanted)}
    candidates = []
    for row in results:
        name = recs.normalize_text(str(row.get("title") or ""))
        if {match.group(0) for match in variants.finditer(name)} != expected_variants:
            continue
        if wanted not in name:
            continue
        duration = int(track.get("duration") or 0)
        if duration and row.get("duration") and abs(float(row["duration"]) - duration) > max(16, duration * .1):
            continue
        candidates.append(row)
    return recs.rank_preview_candidates(
        artist,
        title,
        album,
        int(track.get("duration") or 0),
        candidates,
    )


def _nav_song_score(track: dict, song: dict) -> int:
    wanted = canonicalize(
        artist=csv_import.primary_artist(track),
        title=str(track.get("title") or ""),
    )
    found = canonicalize(
        artist=str(song.get("artist") or ""),
        title=str(song.get("title") or ""),
    )
    wanted_title = wanted.get("canonical_title") or ""
    found_title = found.get("canonical_title") or ""
    if not wanted_title or wanted_title != found_title:
        return -1
    score = 20
    wanted_artist = wanted.get("canonical_artist") or ""
    found_artist = found.get("canonical_artist") or ""
    if wanted_artist and found_artist:
        if wanted_artist == found_artist:
            score += 12
        elif wanted_artist in found_artist or found_artist in wanted_artist:
            score += 7
        else:
            return -1
    expected_duration = int(track.get("duration") or 0)
    try:
        actual_duration = int(song.get("duration") or 0)
    except (TypeError, ValueError):
        actual_duration = 0
    if expected_duration and actual_duration and abs(expected_duration - actual_duration) <= 12:
        score += 4
    return score


async def _resolve_navidrome_playlist_ids(tracks: list[dict], nav_user: str, nav_pass: str) -> tuple[list[str], list[str]]:
    from app.services.media import navidrome as nav

    sem = asyncio.Semaphore(8)

    async def one(track: dict) -> tuple[str, str]:
        async with sem:
            query = f"{csv_import.primary_artist(track)} {track.get('title') or ''}".strip()
            songs = await nav.search_tracks(query, song_count=12, user=nav_user, password=nav_pass)
        ranked = sorted(
            ((_nav_song_score(track, song), song) for song in songs if isinstance(song, dict)),
            key=lambda pair: pair[0],
            reverse=True,
        )
        if ranked and ranked[0][0] >= 20 and ranked[0][1].get("id"):
            return str(ranked[0][1]["id"]), ""
        return "", _csv_track_label(track)

    matches = await asyncio.gather(*(one(track) for track in tracks), return_exceptions=True)
    ids: list[str] = []
    missing: list[str] = []
    for track, result in zip(tracks, matches):
        if isinstance(result, Exception):
            ids.append("")
            missing.append(_csv_track_label(track))
            continue
        track_id, label = result
        ids.append(track_id)
        if label:
            missing.append(label)
    return ids, missing


async def _create_csv_playlist(playlist_name: str, tracks: list[dict], nav_user: str, nav_pass: str, *, scan: bool, existing_playlist_id: str = "") -> dict:
    from app.services.media import navidrome as nav

    if scan:
        await nav.start_scan()
        # Navidrome scans asynchronously; give fresh imports a moment to index.
        await asyncio.sleep(4)
    track_ids, missing = await _resolve_navidrome_playlist_ids(tracks, nav_user, nav_pass)
    for retry_delay in (6, 8, 10) if scan else ():
        if not missing:
            break
        await asyncio.sleep(retry_delay)
        retry_indexes = [index for index, track_id in enumerate(track_ids) if not track_id]
        retry_tracks = [tracks[index] for index in retry_indexes]
        retry_ids, retry_missing = await _resolve_navidrome_playlist_ids(retry_tracks, nav_user, nav_pass)
        for index, track_id in zip(retry_indexes, retry_ids):
            if track_id:
                track_ids[index] = track_id
        missing = retry_missing

    current = await nav.playlist_detail(existing_playlist_id, user=nav_user, password=nav_pass) if existing_playlist_id else None
    if existing_playlist_id and (not current or str(current.get('owner') or '').casefold() != nav_user.casefold()):
        return {"created": False, "trackCount": 0, "missing": missing, "error": "Playlist ownership changed"}
    playlist_id = existing_playlist_id or await nav.create_playlist(playlist_name, user=nav_user, password=nav_pass)
    if not playlist_id:
        return {"created": False, "trackCount": 0, "missing": missing, "missingIndexes": list(range(len(tracks)))}
    already = {str(song.get('id')) for song in (current or {}).get('tracks', [])}
    indexed_ids = [(index, track_id) for index, track_id in enumerate(track_ids) if track_id and track_id not in already]
    missing_indexes = [index for index, track_id in enumerate(track_ids) if not track_id]
    ordered_track_ids = [track_id for _, track_id in indexed_ids]
    added_count = 0
    for offset in range(0, len(ordered_track_ids), 50):
        batch = ordered_track_ids[offset:offset + 50]
        updated = await nav.update_playlist(
            playlist_id,
            add_track_ids=batch,
            user=nav_user,
            password=nav_pass,
        )
        if not updated:
            return {
                "created": True,
                "playlistId": playlist_id,
                "trackCount": added_count,
                "missing": missing,
                "missingIndexes": sorted([*missing_indexes, *(index for index, _ in indexed_ids[added_count:])]),
                "error": "Navidrome stopped accepting playlist tracks",
            }
        added_count += len(batch)
    return {
        "created": True,
        "playlistId": playlist_id,
        "trackCount": added_count,
        "missing": missing,
        "missingIndexes": missing_indexes,
    }


async def _process_csv_request(request_id: str, inbox_file: Path) -> bool:
    """Download missing CSV tracks and build the requested Navidrome playlist."""
    content = inbox_file.read_text(encoding="utf-8").strip()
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
        tracks = csv_import.parse_tracks(csv_path.read_bytes())
    except Exception as e:
        _update_status(request_id, "FAILED", f"CSV parse error: {e}")
        return False
    if not tracks:
        _update_status(request_id, "FAILED", "No tracks found in CSV")
        return False

    status = mq.read_status(request_id) or {}
    personal = personal_library.folder_for(status.get("libraryUser") or "") if personal_library.enabled() else None
    download_tracks = [(row, track) for row, track in enumerate(tracks) if _csv_download_enabled(track)]
    logger.info("Worker: processing CSV %s with %d playlist tracks, %d missing", request_id, len(tracks), len(download_tracks))
    _update_status(request_id, "PROCESSING", f"Matching {len(download_tracks)} missing tracks from CSV")

    succeeded = 0
    failed_tracks: list[str] = []
    review: dict[int, str] = {}
    duplicate_tracks: list[str] = []
    staging_dir = mq._dirs()["staging"] / request_id
    await asyncio.to_thread(dedup.rebuild_index_if_needed)
    albums = None

    for index, (row, track) in enumerate(download_tracks, start=1):
        artist = str(track.get("artist") or "").strip()
        title = str(track.get("title") or "").strip()
        label = _csv_track_label(track)
        _update_status(
            request_id,
            "PROCESSING",
            f"Matching {index}/{len(download_tracks)}: {label}",
            extra={"csvTrackIndex": index, "csvTrackTotal": len(download_tracks), "csvTrack": label,
                   "downloadPercent": round(98 * (index - 1) / len(download_tracks), 1),
                   "downloadStatus": "matching", "csvTrackArtwork": ""},
        )
        duplicate = dedup.duplicate_lookup(artist=artist, title=title)
        matched_path = str(duplicate.get("matched_path") or "")
        if personal and duplicate["status"] == "exact_duplicate" and artist and matched_path and Path(matched_path).is_file():
            await asyncio.to_thread(_transfer_personal, Path(matched_path), personal, {"artist": artist, "title": title})
            succeeded += 1
            continue
        if not personal and duplicate["status"] in ("exact_duplicate", "possible_duplicate") and (not matched_path or Path(matched_path).exists()):
            duplicate_tracks.append(label)
            logger.info("Worker: CSV duplicate blocked id=%s track=%s", request_id, label)
            continue
        match = await _csv_source_match(track)
        if not match.result or match.confidence == "low":
            failed_tracks.append(label)
            review[row] = "No confident source match"
            logger.warning("Worker: CSV low-confidence source id=%s track=%s score=%.1f", request_id, label, match.score)
            continue

        url = str(match.result.get("url") or "")
        source_id = _personal_source_id(mq.extract_youtube_id(url))
        if personal and source_id:
            existing = await asyncio.to_thread(dedup.recording_path, source_id)
            if existing:
                await asyncio.to_thread(_transfer_personal, existing, personal, {"artist": artist, "title": title}, source_id)
                succeeded += 1
                continue
        track_staging = staging_dir / f"{index:04d}-{mq._safe_filename(f'{artist}_{title}'[:60])}"
        youtube_id = mq.extract_youtube_id(url)
        _update_status(request_id, "PROCESSING", f"Downloading {index}/{len(download_tracks)}: {label}",
                       extra={"downloadStatus": "downloading", "csvTrackArtwork": f"https://i.ytimg.com/vi/{youtube_id}/mqdefault.jpg" if youtube_id else ""})
        ok, err = await ytdlp.download(url, track_staging, key=request_id,
                                       on_progress=_progress_writer(request_id, index - 1, len(download_tracks)))
        if request_id in _STOP_REQUESTS:
            raise asyncio.CancelledError()
        if not ok:
            logger.warning("Worker: CSV download failed id=%s track=%s: %s", request_id, label, err[:120])
            failed_tracks.append(label)
            review[row] = "Download or import failed"
            continue

        if albums is None:
            albums = await asyncio.to_thread(album_groups.AlbumIndex, personal or get_settings().final_music_dir)
        prepared = await _tag_youtube_staging(track_staging, track, albums)
        if not prepared:
            failed_tracks.append(label)
            review[row] = "Download or import failed"
            continue
        if personal:
            for audio_file, metadata in prepared:
                await asyncio.to_thread(_transfer_personal, audio_file, personal, metadata, source_id if len(prepared) == 1 else "")
            succeeded += 1
            continue
        logger.info(
            "Worker: CSV source matched id=%s track=%s confidence=%s score=%.1f url=%s",
            request_id, label, match.confidence, match.score, str(match.result.get("url") or "")[:100],
        )
        beets_result = await asyncio.to_thread(_beets_import, track_staging, singleton=True)
        if beets_result.skipped or not beets_result.ok:
            logger.warning(
                "Worker: CSV beets import failed id=%s track=%s: %s",
                request_id, label, beets_result.message or "beets import failed",
            )
            failed_tracks.append(label)
            review[row] = "Download or import failed"
            continue
        for imported_path in beets_result.imported_paths:
            dedup.add_track(artist, title, imported_path, "csv_import")
        succeeded += 1

    _update_status(request_id, "PROCESSING", "Finishing playlist import",
                   extra={"downloadStatus": "importing", "downloadPercent": 99})
    playlist_result: dict = {}
    cred_fp = mq._dirs()["uploads"] / f"{request_id}.nav.json"
    if personal and succeeded and not cred_fp.exists():
        await _trigger_navidrome_scan(request_id)
    if cred_fp.exists():
        try:
            creds = json.loads(cred_fp.read_text(encoding="utf-8"))
            nav_user = str(creds.get("nav_user") or "")
            nav_pass = str(creds.get("nav_pass") or "")
            if nav_user and nav_pass:
                playlist_result = await _create_csv_playlist(
                    playlist_name,
                    tracks,
                    nav_user,
                    nav_pass,
                    scan=succeeded > 0,
                    existing_playlist_id=str(creds.get('playlist_id') or ''),
                )
                logger.info(
                    "Worker: Navidrome CSV playlist %r created=%s tracks=%s missing=%s",
                    playlist_name,
                    playlist_result.get("created"),
                    playlist_result.get("trackCount"),
                    len(playlist_result.get("missing") or []),
                )
        except Exception as e:
            logger.warning("Worker: Navidrome playlist creation failed: %s", e)
            playlist_result = {"created": False, "error": str(e)[:160]}
        finally:
            try:
                cred_fp.unlink(missing_ok=True)
            except Exception:
                pass

    msg = f"{succeeded}/{len(download_tracks)} missing tracks downloaded"
    if duplicate_tracks:
        msg += f". Already available: {', '.join(duplicate_tracks[:5])}"
    if failed_tracks:
        msg += f". Could not confidently match: {', '.join(failed_tracks[:5])}"
    if playlist_result.get("created") and playlist_result.get("error"):
        msg += (
            f". Playlist created with {playlist_result.get('trackCount', 0)}/{len(tracks)} tracks, "
            "but Navidrome stopped accepting additions"
        )
    elif playlist_result.get("created"):
        msg += f". Playlist created with {playlist_result.get('trackCount', 0)}/{len(tracks)} tracks"
    elif playlist_result:
        msg += ". Downloads finished, but the Navidrome playlist could not be created"

    for row in playlist_result.pop("missingIndexes", ()):
        review.setdefault(row, "Could not add this track to the playlist")
    success = bool(succeeded or duplicate_tracks or not download_tracks)
    status = "DONE" if success else "FAILED"
    _update_status(
        request_id,
        status,
        msg,
        extra={
            "csvSucceeded": succeeded,
            "csvFailed": len(failed_tracks),
            "csvPlaylist": playlist_result,
            "csvReview": {str(row): reason for row, reason in sorted(review.items())},
            "downloadPercent": 100,
            "downloadStatus": "done" if success else "failed",
            "csvTrackArtwork": "",
        },
    )
    logger.info("Worker: CSV %s complete — %s", request_id, msg)
    return success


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

    except asyncio.CancelledError:
        action = _STOP_REQUESTS.pop(request_id, "")
        if not action:
            raise
        _finish_stopped(request_id, inbox_file, action)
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
        _STOP_REQUESTS.pop(request_id, None)
        _clear_current()


# ── Pause / cancel from Downloads ─────────────────────────────────────────────
# request_id -> "pause" | "cancel" for the request the worker is running now.
_STOP_REQUESTS: dict[str, str] = {}
_CURRENT: dict[str, asyncio.Task] = {}


def _progress_writer(request_id: str, completed: int = 0, total: int | None = None):
    """yt-dlp progress callback (runs in a worker thread)."""
    def write(percent: float) -> None:
        data = mq.read_status(request_id) or {}
        if (data.get("status") or "") != "PROCESSING":
            return
        part = min(100, max(0, float(percent)))
        overall = (completed + part / 100) * 98 / total if total else part
        data["downloadPercent"] = round(overall, 1)
        data["downloadStatus"] = "downloading" if percent < 100 else "converting"
        data["updated_at"] = time.time()
        mq.write_status(request_id, data)
    return write


def stop_current(request_id: str, action: str) -> bool:
    """Pause or cancel the request the worker is processing right now.

    Kills its yt-dlp download (or stops waiting on Soulseek) and moves the
    request to paused/ (pause) or failed/ as "Cancelled by user." (cancel).
    Returns False when that request isn't the one running.
    """
    task = _CURRENT.get(request_id)
    if not task or task.done():
        return False
    _STOP_REQUESTS[request_id] = "pause" if action == "pause" else "cancel"
    ytdlp.stop_download(request_id)
    task.cancel()
    return True


def _finish_stopped(request_id: str, inbox_file: Path, action: str) -> None:
    d = mq._dirs()
    shutil.rmtree(d["staging"] / request_id, ignore_errors=True)
    if action == "pause":
        d["paused"].mkdir(parents=True, exist_ok=True)
        if inbox_file.exists():
            inbox_file.replace(d["paused"] / inbox_file.name)
        saved = mq.read_status(request_id)
        _update_status(request_id, "PAUSED", "Paused. It starts again from the beginning when you resume.",
                       extra={"downloadPercent": saved.get("downloadPercent") if saved.get("sourceType") == "csv" else None,
                              "downloadStatus": "paused"})
    else:
        d["failed"].mkdir(parents=True, exist_ok=True)
        if inbox_file.exists():
            inbox_file.replace(d["failed"] / inbox_file.name)
        _update_status(request_id, "FAILED", "Cancelled by user.",
                       extra={"downloadPercent": None, "downloadStatus": "cancelled"})
    logger.info("Worker: %s request %s", "paused" if action == "pause" else "cancelled", request_id)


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
                task = asyncio.create_task(_process_request(request_id, inbox_file))
                _CURRENT[request_id] = task
                try:
                    await task
                except asyncio.CancelledError:
                    # Our own task was stopped from Downloads: keep going.
                    # The loop itself being cancelled still stops the worker.
                    if not task.cancelled() or asyncio.current_task().cancelling():
                        raise
                finally:
                    _CURRENT.pop(request_id, None)
            else:
                await asyncio.sleep(_POLL_INTERVAL)
        except asyncio.CancelledError:
            logger.info("Music worker stopping")
            break
        except Exception as e:
            logger.warning("Worker loop error: %s", e)
            await asyncio.sleep(_POLL_INTERVAL)
