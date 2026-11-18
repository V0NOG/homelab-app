"""Resolve Navidrome songs to files and enforce library removal ownership."""
import asyncio
import json
import logging
from pathlib import Path, PurePosixPath

from fastapi import HTTPException

from app.services.media import navidrome as nav
from app.services.media import navidrome_admin as admin
from app.config import get_settings
from app.services.music import duplicates, personal_library, queue

logger = logging.getLogger(__name__)


def _requested_by(path: Path, claims: dict) -> bool:
    username = str(claims.get("sub") or "")
    if not username:
        return False
    for status_file in queue._dirs()["status"].glob("*.json"):
        try:
            status = json.loads(status_file.read_text())
            if status.get("nav_user") != username or status.get("status") != "DONE":
                continue
            paths = status.get("imported_paths") or []
            if isinstance(paths, list) and any(isinstance(p, str) and p and Path(p).resolve() == path for p in paths):
                return True
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    return False


def _resolve_song_path(raw: str, roots: list[Path]) -> Path:
    raw = raw.strip().replace("\\", "/")
    if not raw or "\x00" in raw or ".." in Path(raw).parts:
        raise HTTPException(404, "Song file not found in the music library")
    relative = raw.removeprefix("/music/")
    matches = set()
    for root in roots:
        root = root.resolve()
        path = (root / relative).resolve()
        if path.is_relative_to(root) and duplicates._is_audio_candidate(path):
            matches.add(path)
    if len(matches) != 1:
        raise HTTPException(404, "Song file could not be uniquely matched in the music library")
    return matches.pop()


async def remove_song(song_id: str, claims: dict) -> dict:
    user, password = await nav.viewer_credentials(claims)
    if user == "":
        raise HTTPException(409, "Link your Navidrome account before deleting songs")
    payload = await nav._get("/rest/getSong.view", {"id": song_id}, user=user, password=password)
    song = payload.get("song") or {}
    if payload.get("status") != "ok" or str(song.get("id") or "") != song_id:
        raise HTTPException(404, "Song not found in your Navidrome library")
    private = personal_library.enabled()
    # Subsonic path is often a virtual Artist/Album/Title path derived from
    # tags. Only the native song record identifies the actual disk file.
    if not admin.configured():
        raise HTTPException(503, "Navidrome admin connection is required to locate the song file safely")
    try:
        native = await admin._request_json("GET", f"/song/{song_id}")
    except admin.NavidromeAdminError:
        raise HTTPException(503, "Could not read the song's real file location from Navidrome")
    if not isinstance(native, dict) or str(native.get("id") or "") != song_id:
        raise HTTPException(404, "Navidrome did not return the selected song's file record")
    settings = get_settings()
    library_root = PurePosixPath(str(native.get("libraryPath") or ""))
    if not library_root.is_absolute() or ".." in library_root.parts:
        raise HTTPException(404, "Song library folder is not configured for removal")
    if private and user:
        root = personal_library.folder_for(user)
        expected = PurePosixPath(getattr(settings, "navidrome_private_music_root", "/music-private")) / root.name
        if library_root != expected:
            raise HTTPException(403, "This song is outside your personal music library")
    else:
        shared = PurePosixPath(getattr(settings, "navidrome_music_root", "/music"))
        if not library_root.is_relative_to(shared):
            raise HTTPException(404, "Song library folder is not mapped to Atrium's music folder")
        root = settings.final_music_dir / str(library_root.relative_to(shared))
        if not root.resolve().is_relative_to(settings.final_music_dir.resolve()):
            raise HTTPException(404, "Song library folder escapes Atrium's music folder")
    native_path = PurePosixPath(str(native.get("path") or ""))
    if native_path.is_absolute():
        if not native_path.is_relative_to(library_root):
            raise HTTPException(404, "Song file is outside its Navidrome library")
        native_path = native_path.relative_to(library_root)
    path = await asyncio.to_thread(_resolve_song_path, str(native_path), [root])
    if not private and claims.get("role") != "admin":
        if not await asyncio.to_thread(_requested_by, path, claims):
            raise HTTPException(403, "You can delete songs you requested. Ask an administrator to remove other shared songs.")
    try:
        result = await asyncio.to_thread(duplicates.quarantine_duplicate, duplicates._file_id(path), path=path)
    except FileNotFoundError:
        raise HTTPException(404, "Song was already removed")
    result.update(song_id=song_id, file_id=duplicates._file_id(path))
    return await rescan_after_removal(result)


async def rescan_after_removal(result: dict) -> dict:
    # Invalidate even if Navidrome is unavailable. Removal has already succeeded;
    # do not turn a rescan failure into a misleading deletion failure.
    nav.mark_catalog_changed()
    try:
        started = await nav.start_scan()
    except Exception:
        logger.warning("Navidrome rescan failed after song removal", exc_info=True)
        started = False
    return {**result, "scan_started": bool(started)}
