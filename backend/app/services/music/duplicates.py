from __future__ import annotations

import base64
import hashlib
import json
import re
import shutil
import subprocess
import threading
import time
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from mutagen import File as MutagenFile

from app.config import get_settings
from app.services.music.tagger import (
    artwork_candidates,
    ensure_cover_art,
    fetch_artwork_url,
    tag_audio_file,
    write_album_hint,
    write_cover_art,
    write_metadata_hints,
    write_title_hint,
)
from app.services.music.track_identity import canonicalize, clean_youtube_title

_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}
_REPAIR_EXTS = {".mp3", ".flac", ".m4a"}
_SIDECAR_NAMES = {
    "cover.jpg", "cover.jpeg", "cover.png",
    "folder.jpg", "folder.jpeg", "folder.png",
    "front.jpg", "front.jpeg", "front.png",
}
_CACHE_TTL_SECONDS = 15 * 60
_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, Any] = {"rows": None, "scanned_at": 0.0}
_SCAN_LOCK = threading.Lock()
_SCAN_STATE: dict[str, Any] = {"running": False, "started_at": 0.0}
_REPAIR_LOCK = threading.Lock()
_REPAIR_STATE: dict[str, dict[str, Any]] = {}
_SEARCH_LOCK = threading.Lock()
_SEARCH_CACHE: dict[str, dict[str, Any]] = {}
_SEARCH_CACHE_TTL_SECONDS = 5 * 60
_COVER_SCAN_LOCK = threading.Lock()
_COVER_SCAN_STATE: dict[str, Any] = {"running": False, "started_at": 0.0, "finished_at": 0.0, "error": ""}
_ARTWORK_APPLY_LOCK = threading.Lock()
_ARTWORK_APPLY_RUNNING: set[str] = set()


def _file_id(path: Path) -> str:
    return hashlib.blake2s(str(path.resolve()).encode("utf-8"), digest_size=12).hexdigest()


def _safe_roots() -> list[Path]:
    settings = get_settings()
    roots = [settings.final_music_dir, settings.user_media_root]
    return [r.resolve() for r in roots if r and r.exists()]


def _cache_file() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "music_library_index.json"


def _cover_ignore_file() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "music_cover_ignore.json"


def _cover_issues_file() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "music_cover_issues.json"


def _artwork_history_file() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "music_artwork_history.json"


def _cover_art_cache_dir() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "cover_art"


def _cover_thumb_cache_dir() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "cover_art_thumbs"


def _is_under(path: Path, root: Path) -> bool:
    try:
        resolved = path.resolve()
        root = root.resolve()
        return resolved == root or str(resolved).startswith(str(root) + "/")
    except Exception:
        return False


def _is_audio_candidate(path: Path) -> bool:
    try:
        return path.is_file() and not path.name.startswith("._") and path.suffix.lower() in _AUDIO_EXTS
    except Exception:
        return False


def _dedupe_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    unique: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        file_id = str(row.get("id") or "")
        raw_path = str(row.get("path") or "")
        try:
            path = Path(raw_path).resolve() if raw_path else None
        except Exception:
            path = None
        key = file_id or (str(path) if path else "")
        if not key or key in seen:
            continue
        if path and path.name.startswith("._"):
            continue
        seen.add(key)
        unique.append(row)
    return unique


def _tags(path: Path) -> tuple[str, str, str]:
    try:
        audio = MutagenFile(str(path), easy=True)
        if audio:
            artist = next(iter(audio.get("artist", []) or audio.get("albumartist", []) or []), "")
            title = next(iter(audio.get("title", []) or []), "")
            album = next(iter(audio.get("album", []) or []), "")
            if title:
                return artist or "", title or "", album or ""
    except Exception:
        pass

    stem = path.stem
    artist = ""
    title = stem
    for sep in (" - ", " – ", " — "):
        if sep in stem:
            artist, title = [p.strip() for p in stem.split(sep, 1)]
            break
    if not artist:
        parent = path.parent.name
        if parent.lower() not in {"library", "music", "users", "disc 1", "disc 2"}:
            artist = parent
    return artist, title, path.parent.name


def _scan_files() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for root in _safe_roots():
        for path in root.rglob("*"):
            try:
                if not _is_audio_candidate(path):
                    continue
                file_id = _file_id(path)
                if file_id in seen_ids:
                    continue
                seen_ids.add(file_id)
                artist, title, album = _tags(path)
                ident = canonicalize(
                    artist=clean_youtube_title(artist),
                    title=clean_youtube_title(title),
                )
                key = ident.get("canonical_track_key") or ""
                if not key:
                    continue
                stat = path.stat()
                rows.append({
                    "id": file_id,
                    "path": str(path.resolve()),
                    "filename": path.name,
                    "folder": path.parent.name,
                    "artist": artist,
                    "title": clean_youtube_title(title) or title,
                    "album": album,
                    "size": stat.st_size,
                    "mtime": stat.st_mtime,
                    "canonicalKey": key,
                })
            except Exception:
                continue
    return rows


def _read_disk_cache() -> tuple[list[dict[str, Any]], float]:
    fp = _cache_file()
    if not fp.exists():
        return [], 0.0
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        rows = data.get("rows") if isinstance(data, dict) else []
        scanned_at = float(data.get("scanned_at") or 0) if isinstance(data, dict) else 0.0
        if isinstance(rows, list):
            return _dedupe_rows([row for row in rows if isinstance(row, dict)]), scanned_at
    except Exception:
        pass
    return [], 0.0


def _write_disk_cache(rows: list[dict[str, Any]], scanned_at: float) -> None:
    try:
        fp = _cache_file()
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps({"scanned_at": scanned_at, "rows": rows}), encoding="utf-8")
        tmp.replace(fp)
    except Exception:
        pass


def _clear_search_cache() -> None:
    with _SEARCH_LOCK:
        _SEARCH_CACHE.clear()


def _read_json_file(path: Path, fallback: Any) -> Any:
    try:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return fallback


def _write_json_file(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _record_artwork_history(
    action: str,
    title: str,
    message: str = "",
    *,
    severity: str = "ok",
    updated: int = 0,
    items: list[dict[str, Any]] | None = None,
    source: str = "",
    details: list[dict[str, Any]] | None = None,
) -> None:
    source = str(source or "")[:300]
    event = {
        "id": f"art-{int(time.time() * 1000)}-{hashlib.blake2s((title + message + source).encode('utf-8'), digest_size=4).hexdigest()}",
        "ts": time.time(),
        "action": str(action or "artwork")[:60],
        "title": str(title or "Artwork updated")[:180],
        "message": str(message or "")[:300],
        "severity": severity if severity in {"info", "ok", "warn", "bad"} else "info",
        "updated": max(0, int(updated or 0)),
        "source": source,
        "sourceThumbUrl": source if source.startswith(("http://", "https://")) else "",
        "items": [
            {
                "id": str(item.get("id") or "")[:80],
                "filename": str(item.get("filename") or "")[:180],
                "artist": str(item.get("artist") or "")[:120],
                "title": str(item.get("title") or "")[:160],
                "album": str(item.get("album") or "")[:160],
            }
            for item in (items or [])[:12]
            if isinstance(item, dict)
        ],
        "details": [
            {
                "id": str(detail.get("id") or "")[:80],
                "filename": str(detail.get("filename") or "")[:180],
                "artistBefore": str(detail.get("artistBefore") or "")[:120],
                "artistAfter": str(detail.get("artistAfter") or "")[:120],
                "titleBefore": str(detail.get("titleBefore") or "")[:160],
                "titleAfter": str(detail.get("titleAfter") or "")[:160],
                "albumBefore": str(detail.get("albumBefore") or "")[:160],
                "albumAfter": str(detail.get("albumAfter") or "")[:160],
                "coverBefore": detail.get("coverBefore") if isinstance(detail.get("coverBefore"), dict) else {},
                "coverAfter": detail.get("coverAfter") if isinstance(detail.get("coverAfter"), dict) else {},
                "metadataChanged": bool(detail.get("metadataChanged")),
                "coverChanged": bool(detail.get("coverChanged")),
            }
            for detail in (details or [])[:12]
            if isinstance(detail, dict)
        ],
    }
    data = _read_json_file(_artwork_history_file(), [])
    rows = data if isinstance(data, list) else []
    rows.insert(0, event)
    _write_json_file(_artwork_history_file(), rows[:80])


def artwork_history(limit: int = 12) -> dict[str, Any]:
    data = _read_json_file(_artwork_history_file(), [])
    rows = data if isinstance(data, list) else []
    max_items = max(1, min(int(limit or 12), 40))
    return {"items": rows[:max_items]}


def _issue_album(issue: dict[str, Any]) -> dict[str, Any]:
    album = issue.get("album")
    return album if isinstance(album, dict) else {}


def _issue_item(issue: dict[str, Any]) -> dict[str, Any]:
    item = issue.get("item")
    return item if isinstance(item, dict) else {}


def _issue_query(issue: dict[str, Any]) -> str:
    album = _issue_album(issue)
    item = _issue_item(issue)
    return " ".join(str(part or "").strip() for part in (
        item.get("artist") or album.get("artist"),
        item.get("album") or album.get("album"),
        item.get("title") or item.get("repairTitle"),
    ) if str(part or "").strip())


async def repair_cover_issues_bulk(limit: int = 20, *, dry_run: bool = False) -> dict[str, Any]:
    payload = cover_issues(limit=limit, refresh=False, include_ignored=False)
    issues = payload.get("items") if isinstance(payload.get("items"), list) else []
    max_items = max(1, min(int(limit or 20), 50))
    processed: list[dict[str, Any]] = []
    queued = 0
    updated = 0
    skipped = 0
    failed = 0

    for issue in issues[:max_items]:
        try:
            issue_id = str(issue.get("id") or "")
            target_ids = [str(v).strip() for v in (issue.get("targetFileIds") or []) if str(v).strip()]
            album = _issue_album(issue)
            item = _issue_item(issue)
            row = {
                "id": issue_id,
                "kind": str(issue.get("kind") or ""),
                "title": " - ".join(part for part in (item.get("artist") or album.get("artist") or "", item.get("title") or album.get("album") or "") if part),
                "reason": str(issue.get("reason") or ""),
                "status": "skipped",
                "message": "",
            }

            choices = issue.get("coverChoices") if isinstance(issue.get("coverChoices"), list) else []
            choice = next((c for c in choices if isinstance(c, dict) and c.get("recommended")), None) or next((c for c in choices if isinstance(c, dict)), None)
            source_id = str(((choice or {}).get("item") or {}).get("id") or "")
            if source_id and target_ids:
                if dry_run:
                    row.update({"status": "ready", "message": "Would apply embedded cover across target tracks"})
                else:
                    result = await apply_album_cover(source_id, target_ids)
                    updated += int(result.get("updated") or 0)
                    row.update({"status": "updated", "message": f"{int(result.get('updated') or 0)} tracks updated"})
                queued += 1
                processed.append(row)
                continue

            query = _issue_query(issue)
            if not query or not target_ids:
                skipped += 1
                row["message"] = "Missing query or target tracks"
                processed.append(row)
                continue

            candidates = (await search_artwork(query, limit=1)).get("items") or []
            image_url = str((candidates[0] or {}).get("imageUrl") or "") if candidates else ""
            if not image_url:
                skipped += 1
                row["message"] = "No artwork candidate found"
                processed.append(row)
                continue

            if dry_run:
                row.update({"status": "ready", "message": "Would queue artwork update"})
            else:
                result = await apply_artwork_url(
                    image_url,
                    target_ids,
                    album=album,
                    apply_scope=str(issue.get("kind") or ""),
                    artist_hint=str(item.get("artist") or album.get("artist") or ""),
                    title_hint=str(item.get("title") or ""),
                    album_hint=str(album.get("album") or item.get("album") or ""),
                )
                row.update({"status": "updated", "message": f"{int(result.get('updated') or 0)} tracks updated"})
                updated += int(result.get("updated") or 0)
            queued += 1
            processed.append(row)
        except Exception as e:
            failed += 1
            processed.append({
                "id": str(issue.get("id") or ""),
                "kind": str(issue.get("kind") or ""),
                "title": "",
                "reason": str(issue.get("reason") or ""),
                "status": "failed",
                "message": str(e)[:220],
            })

    if not dry_run:
        _record_artwork_history(
            "repair_all",
            "Repair all queued",
            f"{queued} issue{'s' if queued != 1 else ''} queued/applied; {updated} track{'s' if updated != 1 else ''} updated; {skipped} skipped; {failed} failed",
            severity="ok" if not failed else "warn",
            updated=updated,
        )

    return {
        "ok": True,
        "dryRun": dry_run,
        "queued": queued,
        "updated": updated,
        "skipped": skipped,
        "failed": failed,
        "items": processed,
        "history": artwork_history(8).get("items", []),
    }


def _cache_rows(*, refresh: bool = False, allow_scan: bool = True) -> list[dict[str, Any]]:
    now = time.time()
    with _CACHE_LOCK:
        rows = _CACHE.get("rows")
        scanned_at = float(_CACHE.get("scanned_at") or 0)
        if not refresh and isinstance(rows, list) and now - scanned_at < _CACHE_TTL_SECONDS:
            return rows

        disk_rows, disk_scanned_at = _read_disk_cache()
        if not refresh and disk_rows and now - disk_scanned_at < _CACHE_TTL_SECONDS:
            _CACHE["rows"] = disk_rows
            _CACHE["scanned_at"] = disk_scanned_at
            return disk_rows

        if not allow_scan:
            if isinstance(rows, list):
                return rows
            if disk_rows:
                _CACHE["rows"] = disk_rows
                _CACHE["scanned_at"] = disk_scanned_at
                return disk_rows
            return []

    fresh = _scan_files()
    scanned = time.time()
    with _CACHE_LOCK:
        _CACHE["rows"] = fresh
        _CACHE["scanned_at"] = scanned
    _write_disk_cache(fresh, scanned)
    _clear_search_cache()
    return fresh


def start_background_scan() -> bool:
    with _SCAN_LOCK:
        if _SCAN_STATE.get("running"):
            return False
        _SCAN_STATE["running"] = True
        _SCAN_STATE["started_at"] = time.time()

    def _run() -> None:
        try:
            fresh = _scan_files()
            scanned = time.time()
            with _CACHE_LOCK:
                _CACHE["rows"] = fresh
                _CACHE["scanned_at"] = scanned
            _write_disk_cache(fresh, scanned)
            _clear_search_cache()
        finally:
            with _SCAN_LOCK:
                _SCAN_STATE["running"] = False

    threading.Thread(target=_run, name="music-library-index-scan", daemon=True).start()
    return True


def invalidate_cache() -> None:
    with _CACHE_LOCK:
        _CACHE["rows"] = None
        _CACHE["scanned_at"] = 0.0
    _clear_search_cache()


def _remove_cached_file_id(file_id: str) -> None:
    with _CACHE_LOCK:
        rows = _CACHE.get("rows")
        scanned_at = float(_CACHE.get("scanned_at") or time.time())
        if not isinstance(rows, list):
            rows, scanned_at = _read_disk_cache()
        if not rows:
            return
        rows = [row for row in rows if row.get("id") != file_id]
        _CACHE["rows"] = rows
        _CACHE["scanned_at"] = scanned_at
        _write_disk_cache(rows, scanned_at)
    _clear_search_cache()


def _row_for_path(path: Path) -> dict[str, Any] | None:
    try:
        if not _is_audio_candidate(path):
            return None
        artist, title, album = _tags(path)
        ident = canonicalize(
            artist=clean_youtube_title(artist),
            title=clean_youtube_title(title),
        )
        key = ident.get("canonical_track_key") or ""
        if not key:
            return None
        stat = path.stat()
        return {
            "id": _file_id(path),
            "path": str(path.resolve()),
            "filename": path.name,
            "folder": path.parent.name,
            "artist": artist,
            "title": clean_youtube_title(title) or title,
            "album": album,
            "size": stat.st_size,
            "mtime": stat.st_mtime,
            "canonicalKey": key,
        }
    except Exception:
        return None


def _replace_cached_file_id(old_id: str, path: Path) -> None:
    row = _row_for_path(path)
    if not row:
        _remove_cached_file_id(old_id)
        return
    with _CACHE_LOCK:
        rows = _CACHE.get("rows")
        scanned_at = float(_CACHE.get("scanned_at") or time.time())
        if not isinstance(rows, list):
            rows, scanned_at = _read_disk_cache()
        rows = [existing for existing in (rows or []) if existing.get("id") != old_id and existing.get("id") != row["id"]]
        rows.append(row)
        _CACHE["rows"] = rows
        _CACHE["scanned_at"] = scanned_at
        _write_disk_cache(rows, scanned_at)
    _clear_search_cache()


def cache_info() -> dict[str, Any]:
    rows = _cache_rows(allow_scan=False)
    scanned_at = float(_CACHE.get("scanned_at") or 0)
    if not scanned_at:
        _disk_rows, scanned_at = _read_disk_cache()
    with _SCAN_LOCK:
        refreshing = bool(_SCAN_STATE.get("running"))
        started_at = float(_SCAN_STATE.get("started_at") or 0)
    return {
        "has_cache": bool(rows),
        "scanned_at": scanned_at,
        "age_seconds": max(0, int(time.time() - scanned_at)) if scanned_at else None,
        "ttl_seconds": _CACHE_TTL_SECONDS,
        "track_count": len(rows),
        "refreshing": refreshing,
        "refresh_started_at": started_at if refreshing else None,
    }


def _public_item(item: dict[str, Any]) -> dict[str, Any]:
    path = Path(item.get("path") or "")
    root = get_settings().final_music_dir
    relative = path.relative_to(root).as_posix() if path.is_relative_to(root) else ""
    return {
        "id": item["id"],
        "filename": item["filename"],
        "folder": item["folder"],
        "libraryPath": relative,
        "artist": item.get("artist") or "",
        "title": item.get("title") or "",
        "album": item.get("album") or "",
        "size": item.get("size") or 0,
        "mtime": item.get("mtime") or 0,
        "repairTitle": _repair_title(item),
        "repairSupported": Path(item.get("filename") or "").suffix.lower() in _REPAIR_EXTS,
    }


def _jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 4 or not data.startswith(b"\xff\xd8"):
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        i += 2
        if marker in {0xD8, 0xD9}:
            continue
        if marker == 0xDA or i + 2 > len(data):
            break
        size = int.from_bytes(data[i:i + 2], "big")
        if size < 2:
            break
        if marker in {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF} and i + 7 < len(data):
            height = int.from_bytes(data[i + 3:i + 5], "big")
            width = int.from_bytes(data[i + 5:i + 7], "big")
            return width, height
        i += size
    return None


def _image_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) >= 24 and data.startswith(b"\x89PNG\r\n\x1a\n"):
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    return _jpeg_dimensions(data)


def _cover_blob(path: Path, *, allow_sidecar: bool = True) -> tuple[bytes, str]:
    suffix = path.suffix.lower()
    try:
        if suffix == ".mp3":
            from mutagen.id3 import ID3
            tags = ID3(str(path))
            frames = tags.getall("APIC")
            if frames:
                return bytes(frames[0].data), "embedded"
        if suffix == ".flac":
            from mutagen.flac import FLAC
            pictures = FLAC(str(path)).pictures
            if pictures:
                return bytes(pictures[0].data), "embedded"
        if suffix == ".m4a":
            from mutagen.mp4 import MP4
            covers = MP4(str(path)).get("covr") or []
            if covers:
                return bytes(covers[0]), "embedded"
    except Exception:
        pass
    if not allow_sidecar:
        return b"", ""
    try:
        for name in _SIDECAR_NAMES:
            candidate = path.parent / name
            if candidate.exists() and candidate.is_file():
                return candidate.read_bytes(), "sidecar"
    except Exception:
        pass
    return b"", ""


def _cover_mime(data: bytes) -> str:
    return "image/png" if data.startswith(b"\x89PNG") else "image/jpeg"


def _cover_cache_path(cover_hash: str, mime: str = "image/jpeg") -> Path:
    suffix = ".png" if mime == "image/png" else ".jpg"
    return _cover_art_cache_dir() / f"{cover_hash}{suffix}"


def _write_cover_cache(cover_hash: str, data: bytes, mime: str) -> None:
    if not cover_hash or not data:
        return
    try:
        cache_dir = _cover_art_cache_dir()
        cache_dir.mkdir(parents=True, exist_ok=True)
        target = _cover_cache_path(cover_hash, mime)
        if not target.exists():
            target.write_bytes(data)
    except Exception:
        pass


def _read_cover_cache_entry(cover_hash: str) -> tuple[bytes, str, Path] | None:
    cover_hash = re.sub(r"[^a-f0-9]", "", (cover_hash or "").lower())
    if not cover_hash:
        return None
    for mime in ("image/jpeg", "image/png"):
        path = _cover_cache_path(cover_hash, mime)
        try:
            if path.exists() and path.is_file():
                return path.read_bytes(), mime, path
        except Exception:
            continue
    return None


def _read_cover_cache(cover_hash: str) -> tuple[bytes, str] | None:
    cached = _read_cover_cache_entry(cover_hash)
    if not cached:
        return None
    data, mime, _path = cached
    return data, mime


def cover_blob_for_file(file_id: str) -> tuple[bytes, str, str]:
    path = resolve_file_id(file_id)
    if not path or not path.exists() or not path.is_file():
        raise FileNotFoundError("Library file not found")
    data, source = _cover_blob(path)
    if not data:
        raise FileNotFoundError("Cover art not found")
    mime = _cover_mime(data)
    cover_hash = hashlib.blake2s(data, digest_size=8).hexdigest()
    _write_cover_cache(cover_hash, data, mime)
    return data, mime, source


def cover_blob_for_hash(cover_hash: str, fallback_file_id: str = "") -> tuple[bytes, str, str]:
    cached = _read_cover_cache(cover_hash)
    if cached:
        data, mime = cached
        return data, mime, "cache"
    if fallback_file_id:
        data, mime, source = cover_blob_for_file(fallback_file_id)
        actual_hash = hashlib.blake2s(data, digest_size=8).hexdigest()
        if actual_hash == re.sub(r"[^a-f0-9]", "", (cover_hash or "").lower()):
            return data, mime, source
    raise FileNotFoundError("Cached cover art not found")


def _cover_thumb_path(cover_hash: str) -> Path:
    safe_hash = re.sub(r"[^a-f0-9]", "", (cover_hash or "").lower())
    return _cover_thumb_cache_dir() / f"{safe_hash}.jpg"


def _cover_thumb_blob(cover_hash: str) -> tuple[bytes, str] | None:
    cover_hash = re.sub(r"[^a-f0-9]", "", (cover_hash or "").lower())
    if not cover_hash:
        return None
    thumb = _cover_thumb_path(cover_hash)
    try:
        if thumb.exists() and thumb.is_file():
            return thumb.read_bytes(), "image/jpeg"
    except Exception:
        pass
    cached = _read_cover_cache_entry(cover_hash)
    if not cached:
        return None
    _data, _mime, source = cached
    try:
        thumb.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                "-i", str(source),
                "-vf", "scale=160:160:force_original_aspect_ratio=decrease,pad=160:160:(ow-iw)/2:(oh-ih)/2:color=black",
                "-frames:v", "1",
                str(thumb),
            ],
            check=True,
            timeout=8,
        )
        if thumb.exists() and thumb.is_file():
            return thumb.read_bytes(), "image/jpeg"
    except Exception:
        return None
    return None


def _cover_data_url(cover_hash: str, max_bytes: int = 360_000) -> str:
    thumb = _cover_thumb_blob(cover_hash)
    if thumb:
        data, mime = thumb
    else:
        cached = _read_cover_cache(cover_hash)
        if not cached:
            return ""
        data, mime = cached
    if not data or len(data) > max_bytes:
        return ""
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


def _cover_info(path: Path) -> dict[str, Any]:
    data, source = _cover_blob(path)
    if not data:
        return {"present": False, "source": "", "width": 0, "height": 0, "square": False, "hash": ""}
    dims = _image_dimensions(data) or (0, 0)
    width, height = dims
    ratio_ok = bool(width and height and abs(width - height) <= max(2, int(max(width, height) * 0.02)))
    mime = _cover_mime(data)
    cover_hash = hashlib.blake2s(data, digest_size=8).hexdigest()
    _write_cover_cache(cover_hash, data, mime)
    return {
        "present": True,
        "source": source,
        "width": width,
        "height": height,
        "square": ratio_ok,
        "hash": cover_hash,
        "mime": mime,
    }


def _cover_choice_label(item: dict[str, Any], count: int) -> str:
    title = str(item.get("title") or item.get("filename") or "Cover").strip()
    dims = item.get("cover") or {}
    size = f"{dims.get('width')}x{dims.get('height')}" if dims.get("width") and dims.get("height") else ""
    suffix = f"{count} track{'s' if count != 1 else ''}"
    return " · ".join(part for part in (title, size, suffix) if part)


def _cover_choice_score(choice: dict[str, Any]) -> tuple[int, int, int, int]:
    cover = (choice.get("item") or {}).get("cover") or {}
    width = int(cover.get("width") or 0)
    height = int(cover.get("height") or 0)
    return (
        int(choice.get("count") or 0),
        1 if cover.get("square") else 0,
        min(width, height),
        max(width, height),
    )


def _album_compare_text(value: str) -> str:
    text = _search_text(value)
    text = re.sub(
        r"\b(deluxe|edition|expanded|remaster(?:ed)?|anniversary|bonus|explicit|clean|single|ep|album|version)\b",
        " ",
        text,
    )
    return re.sub(r"\s+", " ", text).strip()


def _similar_album_name(a: str, b: str) -> bool:
    a_cmp, b_cmp = _album_compare_text(a), _album_compare_text(b)
    if not a_cmp or not b_cmp or a_cmp == b_cmp:
        return bool(a_cmp and b_cmp)
    shorter, longer = sorted((a_cmp, b_cmp), key=len)
    if len(shorter) >= 6 and (shorter in longer or longer in shorter):
        return True
    return SequenceMatcher(None, a_cmp, b_cmp).ratio() >= 0.86


def _cover_ignore_map() -> dict[str, Any]:
    data = _read_json_file(_cover_ignore_file(), {})
    return data if isinstance(data, dict) else {}


def set_cover_issue_ignored(issue_id: str, ignored: bool = True) -> dict[str, Any]:
    issue_id = (issue_id or "").strip()
    if not issue_id:
        raise ValueError("Issue id is required")
    data = _cover_ignore_map()
    if ignored:
        data[issue_id] = {"ignored_at": time.time()}
    else:
        data.pop(issue_id, None)
    _write_json_file(_cover_ignore_file(), data)
    return {"ok": True, "id": issue_id, "ignored": bool(ignored)}


def _build_cover_issues(limit: int = 80) -> dict[str, Any]:
    rows = _dedupe_rows(_cache_rows(refresh=False, allow_scan=False))
    rows.sort(key=lambda row: float(row.get("mtime") or 0), reverse=True)
    issues: list[dict[str, Any]] = []
    album_groups: dict[str, dict[str, Any]] = {}
    inspected = 0
    max_tracks = max(120, min(max(1, int(limit or 80)) * 8, 500))

    def add_issue(issue: dict[str, Any]) -> None:
        issue_id = str(issue.get("id") or "")
        if not issue_id:
            return
        issue["ignored"] = False
        issues.append(issue)

    for row in rows:
        if inspected >= max_tracks:
            break
        try:
            path = Path(str(row.get("path") or "")).resolve()
            if not _is_audio_candidate(path) or not any(_is_under(path, root) for root in _safe_roots()):
                continue
            inspected += 1
            public = _public_item(row)
            cover = _cover_info(path)
            public["cover"] = {k: cover[k] for k in ("present", "source", "width", "height", "square")}
            album_name = str(row.get("album") or row.get("folder") or "").strip()
            artist_name = str(row.get("artist") or "").strip()
            album_key_raw = f"{artist_name.lower()}|{album_name.lower()}" if album_name else f"folder|{path.parent}"
            album_key = hashlib.blake2s(album_key_raw.encode("utf-8"), digest_size=8).hexdigest()
            album = album_groups.setdefault(album_key, {
                "id": f"album:{album_key}",
                "kind": "album",
                "artist": artist_name,
                "album": album_name or path.parent.name,
                "folder": path.parent.name,
                "items": [],
                "cover_hashes": set(),
                "missing": 0,
                "non_square": 0,
            })
            album["items"].append({**public, "coverHash": cover.get("hash") or ""})
            if cover.get("hash"):
                album["cover_hashes"].add(cover["hash"])
            if not cover.get("present"):
                album["missing"] += 1
                add_issue({
                    "id": f"track:{row['id']}:missing-cover",
                    "kind": "track",
                    "severity": "bad",
                    "reason": "No embedded or folder cover art",
                    "suggestion": "Repair this song with a clean Artist - Track title, then rescan Navidrome.",
                    "targetFileIds": [public["id"]],
                    "item": public,
                })
            elif cover.get("width") and cover.get("height") and not cover.get("square"):
                album["non_square"] += 1
                add_issue({
                    "id": f"track:{row['id']}:non-square-cover",
                    "kind": "track",
                    "severity": "warn",
                    "reason": f"Cover is {cover['width']}x{cover['height']}, not square",
                    "suggestion": "Repair artwork so Navidrome has a clean square album cover.",
                    "targetFileIds": [public["id"]],
                    "item": public,
                })
        except Exception:
            continue

    for album in album_groups.values():
        items = album["items"]
        if len(items) < 2:
            continue
        repair_item = next((item for item in items if item.get("repairSupported")), items[0])
        cover_hashes = {h for h in album["cover_hashes"] if h}
        missing = int(album["missing"])
        non_square = int(album["non_square"])
        total = len(items)
        if missing == total:
            add_issue({
                "id": f"{album['id']}:missing-cover",
                "kind": "album",
                "severity": "bad",
                "reason": "Album has no embedded cover art on any track",
                "suggestion": "Repair one or more tracks in the album, then trigger a Navidrome scan.",
                "album": {k: album[k] for k in ("artist", "album", "folder")},
                "count": total,
                "targetFileIds": [item["id"] for item in items if item.get("id")],
                "item": repair_item,
            })
        elif missing:
            add_issue({
                "id": f"{album['id']}:partial-cover",
                "kind": "album",
                "severity": "warn",
                "reason": f"{missing} of {total} tracks are missing cover art",
                "suggestion": "Repair the missing tracks so Navidrome does not fall back to a default album image.",
                "album": {k: album[k] for k in ("artist", "album", "folder")},
                "count": total,
                "targetFileIds": [item["id"] for item in items if item.get("id")],
                "item": repair_item,
            })
        if len(cover_hashes) > 1:
            grouped_choices: list[dict[str, Any]] = []
            for cover_hash in sorted(cover_hashes):
                cover_items = [item for item in items if item.get("coverHash") == cover_hash]
                if not cover_items:
                    continue
                representative = next((item for item in cover_items if item.get("repairSupported")), cover_items[0])
                grouped_choices.append({
                    "hash": cover_hash,
                    "count": len(cover_items),
                    "item": representative,
                    "label": _cover_choice_label(representative, len(cover_items)),
                })
            if grouped_choices:
                recommended = max(grouped_choices, key=_cover_choice_score)
                for choice in grouped_choices:
                    choice["recommended"] = choice.get("hash") == recommended.get("hash")
                    if choice["recommended"]:
                        score = _cover_choice_score(choice)
                        choice["recommendation"] = "Recommended - used by most tracks" if score[0] > 1 else "Recommended - best square artwork"
                grouped_choices.sort(key=lambda choice: (not choice.get("recommended"),) + tuple(-v for v in _cover_choice_score(choice)))
            add_issue({
                "id": f"{album['id']}:mixed-covers",
                "kind": "album",
                "severity": "warn",
                "reason": f"Album has {len(cover_hashes)} different embedded covers",
                "suggestion": "Pick the correct embedded cover and apply it to every track in this album.",
                "album": {k: album[k] for k in ("artist", "album", "folder")},
                "count": total,
                "coverChoices": grouped_choices,
                "targetFileIds": [item["id"] for item in items if item.get("id")],
                "item": repair_item,
            })
        if non_square:
            add_issue({
                "id": f"{album['id']}:non-square-cover",
                "kind": "album",
                "severity": "warn",
                "reason": f"{non_square} of {total} tracks have non-square cover art",
                "suggestion": "Repair artwork so the album uses square cover art.",
                "album": {k: album[k] for k in ("artist", "album", "folder")},
                "count": total,
                "targetFileIds": [item["id"] for item in items if item.get("id")],
                "item": repair_item,
            })

    by_artist: dict[str, list[dict[str, Any]]] = {}
    for album in album_groups.values():
        artist_key = _search_text(str(album.get("artist") or ""))
        album_name = str(album.get("album") or "").strip()
        if not artist_key or not album_name:
            continue
        by_artist.setdefault(artist_key, []).append(album)

    for _artist_key, albums in by_artist.items():
        clusters: list[list[dict[str, Any]]] = []
        for album in albums:
            placed = False
            for cluster in clusters:
                if any(_similar_album_name(str(album.get("album") or ""), str(existing.get("album") or "")) for existing in cluster):
                    cluster.append(album)
                    placed = True
                    break
            if not placed:
                clusters.append([album])
        for cluster in clusters:
            names = [str(album.get("album") or "").strip() for album in cluster if str(album.get("album") or "").strip()]
            variants = sorted(set(names), key=lambda name: name.lower())
            if len(variants) < 2:
                continue
            counts = {name: sum(len(album["items"]) for album in cluster if album.get("album") == name) for name in variants}
            target_album = sorted(variants, key=lambda name: (-counts.get(name, 0), len(name), name.lower()))[0]
            all_items = [item for album in cluster for item in album["items"]]
            repair_item = next((item for item in all_items if item.get("repairSupported")), all_items[0])
            issue_key = hashlib.blake2s("|".join(variants).encode("utf-8"), digest_size=8).hexdigest()
            artist = str(cluster[0].get("artist") or "")
            add_issue({
                "id": f"split-album:{_search_text(artist)}:{issue_key}",
                "kind": "split_album",
                "severity": "warn",
                "reason": f"Similar album tags may appear as {len(variants)} albums in Navidrome",
                "suggestion": f"Merge these tracks to the album tag: {target_album}",
                "album": {
                    "artist": artist,
                    "album": target_album,
                    "variants": variants,
                    "targetAlbum": target_album,
                },
                "count": len(all_items),
                "item": repair_item,
            })

    severity_order = {"bad": 0, "warn": 1, "info": 2}
    issues.sort(key=lambda item: (
        severity_order.get(str(item.get("severity") or ""), 9),
        0 if item.get("kind") == "album" else 1,
        str((item.get("album") or {}).get("album") or (item.get("item") or {}).get("title") or ""),
    ))
    return {
        "items": issues,
        "summary": {
            "issues": len(issues),
            "shown": len(issues),
            "ignored": 0,
            "tracks_scanned": inspected,
            "track_total": len(rows),
            "partial": inspected < len(rows),
            "scan_limit": max_tracks,
            "albums_scanned": len(album_groups),
        },
        "cache": cache_info(),
    }


def _cover_scan_info() -> dict[str, Any]:
    with _COVER_SCAN_LOCK:
        return {
            "refreshing": bool(_COVER_SCAN_STATE.get("running")),
            "refresh_started_at": float(_COVER_SCAN_STATE.get("started_at") or 0) or None,
            "last_finished_at": float(_COVER_SCAN_STATE.get("finished_at") or 0) or None,
            "error": _COVER_SCAN_STATE.get("error") or "",
        }


def _read_cover_issues_cache() -> dict[str, Any] | None:
    data = _read_json_file(_cover_issues_file(), None)
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return data
    return None


def _write_cover_issues_cache(payload: dict[str, Any]) -> None:
    payload = {**payload, "scanned_at": time.time()}
    _write_json_file(_cover_issues_file(), payload)


def _cover_empty_payload() -> dict[str, Any]:
    return {
        "items": [],
        "summary": {
            "issues": 0,
            "shown": 0,
            "ignored": len(_cover_ignore_map()),
            "tracks_scanned": 0,
            "track_total": len(_dedupe_rows(_cache_rows(allow_scan=False))),
            "partial": False,
            "scan_limit": 0,
            "albums_scanned": 0,
        },
        "cache": cache_info(),
        "scanned_at": None,
    }


def _filter_cover_payload(payload: dict[str, Any], limit: int, include_ignored: bool) -> dict[str, Any]:
    ignored = _cover_ignore_map()
    max_items = max(1, min(int(limit or 80), 200))
    all_items = []
    for issue in payload.get("items") or []:
        if not isinstance(issue, dict):
            continue
        item = {**issue, "ignored": str(issue.get("id") or "") in ignored}
        if item["ignored"] and not include_ignored:
            continue
        all_items.append(item)
    visible = all_items[:max_items]
    for issue in visible:
        choices = issue.get("coverChoices")
        if not isinstance(choices, list):
            continue
        enriched: list[dict[str, Any]] = []
        for choice in choices:
            if not isinstance(choice, dict):
                continue
            cover_hash = str(choice.get("hash") or "")
            data_url = str(choice.get("thumbDataUrl") or "") or _cover_data_url(cover_hash)
            enriched.append({
                **choice,
                "thumbDataUrl": data_url,
                "coverCacheReady": bool(data_url),
            })
        issue["coverChoices"] = enriched
    summary = dict(payload.get("summary") or {})
    summary.update({
        "issues": len(all_items),
        "shown": len(visible),
        "ignored": len(ignored),
    })
    cache = dict(payload.get("cache") or cache_info())
    cache.update({
        "cover_issues_cached": bool(payload.get("scanned_at")),
        "cover_issues_scanned_at": payload.get("scanned_at"),
        **_cover_scan_info(),
    })
    return {
        "items": visible,
        "summary": summary,
        "cache": cache,
        "scanned_at": payload.get("scanned_at"),
    }


def start_cover_issue_scan(limit: int = 80) -> bool:
    with _COVER_SCAN_LOCK:
        if _COVER_SCAN_STATE.get("running"):
            return False
        _COVER_SCAN_STATE.update({"running": True, "started_at": time.time(), "error": ""})

    def _run() -> None:
        try:
            payload = _build_cover_issues(limit)
            _write_cover_issues_cache(payload)
            with _COVER_SCAN_LOCK:
                _COVER_SCAN_STATE.update({"running": False, "finished_at": time.time(), "error": ""})
        except Exception as e:
            with _COVER_SCAN_LOCK:
                _COVER_SCAN_STATE.update({"running": False, "finished_at": time.time(), "error": str(e)[:240]})

    threading.Thread(target=_run, name="music-cover-issues-scan", daemon=True).start()
    return True


def cover_issues(limit: int = 80, *, refresh: bool = False, include_ignored: bool = False) -> dict[str, Any]:
    limit = max(1, min(int(limit or 80), 200))
    if refresh:
        start_cover_issue_scan(limit)
    payload = _read_cover_issues_cache()
    if not payload:
        start_cover_issue_scan(limit)
        payload = _cover_empty_payload()
    return _filter_cover_payload(payload, limit, include_ignored)


def _search_text(value: str) -> str:
    value = unicodedata.normalize("NFKD", value or "")
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = clean_youtube_title(value) or value
    value = value.lower().replace("&", " and ")
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def _library_search_score(row: dict[str, Any], query: str, tokens: list[str]) -> float:
    fields = {
        "title": _search_text(str(row.get("title") or "")),
        "artist": _search_text(str(row.get("artist") or "")),
        "album": _search_text(str(row.get("album") or "")),
        "filename": _search_text(str(row.get("filename") or "")),
        "folder": _search_text(str(row.get("folder") or "")),
    }
    haystack = " ".join(value for value in fields.values() if value)
    if not query:
        return 0
    if query in haystack:
        return 120 + min(20, len(query))
    if tokens and all(token in haystack for token in tokens):
        return 105 + (8 * len(tokens))

    score = 0.0
    for token in tokens:
        if len(token) < 2:
            continue
        token_score = 0.0
        for value in fields.values():
            words = value.split()
            if token in value:
                token_score = max(token_score, 38)
            if any(word.startswith(token) for word in words):
                token_score = max(token_score, 52)
            token_score = max(token_score, max((SequenceMatcher(None, token, word).ratio() * 44 for word in words), default=0))
        score += token_score

    title_artist = " ".join(part for part in (fields["artist"], fields["title"]) if part)
    score += SequenceMatcher(None, query, title_artist).ratio() * 55
    score += SequenceMatcher(None, query, haystack).ratio() * 28
    return score


def library_search(query: str = "", limit: int = 40, *, refresh: bool = False) -> list[dict[str, Any]]:
    query = _search_text(query or "")
    tokens = [t for t in re.split(r"\s+", query) if t]
    rows = _cache_rows(refresh=refresh, allow_scan=refresh)
    scanned_at = float(_CACHE.get("scanned_at") or 0)
    limit = max(1, min(limit, 500))
    cache_key = f"{scanned_at}:{len(rows)}:{limit}:{query}"
    if not refresh:
        now = time.time()
        with _SEARCH_LOCK:
            cached = _SEARCH_CACHE.get(cache_key)
            if cached and now - float(cached.get("ts") or 0) < _SEARCH_CACHE_TTL_SECONDS:
                return list(cached.get("items") or [])

    matches: list[tuple[float, dict[str, Any]]] = []
    for row in _dedupe_rows(rows):
        score = _library_search_score(row, query, tokens) if query else 1
        if query and score < 42:
            continue
        matches.append((score, row))
    matches.sort(key=lambda item: (-item[0], item[1].get("artist") or "", item[1].get("title") or "", -(item[1].get("mtime") or 0)))
    if not tokens:
        matches.sort(key=lambda item: item[1].get("mtime") or 0, reverse=True)
    result = [_public_item(item) for _score, item in matches[:limit]]
    if not refresh:
        with _SEARCH_LOCK:
            _SEARCH_CACHE[cache_key] = {"ts": time.time(), "items": result}
            if len(_SEARCH_CACHE) > 80:
                oldest = sorted(_SEARCH_CACHE.items(), key=lambda pair: float(pair[1].get("ts") or 0))[:20]
                for key, _value in oldest:
                    _SEARCH_CACHE.pop(key, None)
    return result


def duplicate_groups(limit: int = 50, *, refresh: bool = False, cached_only: bool = False) -> list[dict[str, Any]]:
    buckets: dict[str, list[dict[str, Any]]] = {}
    roots = _safe_roots()
    for row in _dedupe_rows(_cache_rows(refresh=refresh, allow_scan=not cached_only)):
        try:
            path = Path(str(row.get("path") or "")).resolve()
            if not _is_audio_candidate(path):
                continue
            if not any(_is_under(path, root) for root in roots):
                continue
        except Exception:
            continue
        buckets.setdefault(row["canonicalKey"], []).append(row)

    groups = []
    for key, items in buckets.items():
        if len(items) < 2:
            continue
        items.sort(key=lambda x: (x.get("size") or 0, x.get("mtime") or 0), reverse=True)
        keep_id = items[0]["id"]
        public_items = [{**_public_item(item), "recommendedKeep": item["id"] == keep_id} for item in items]
        public_items = [item for item in public_items if item.get("id")]
        if len(public_items) < 2:
            continue
        groups.append({
            "key": hashlib.blake2s(key.encode("utf-8"), digest_size=8).hexdigest(),
            "title": public_items[0].get("title") or "Unknown",
            "artist": public_items[0].get("artist") or "",
            "count": len(public_items),
            "items": public_items,
        })
    groups.sort(key=lambda g: g["count"], reverse=True)
    return groups[: max(1, min(limit, 200))]


def resolve_file_id(file_id: str) -> Path | None:
    file_id = (file_id or "").strip()
    if not file_id:
        return None
    for row in _cache_rows(allow_scan=False):
        if row["id"] == file_id:
            path = Path(row["path"]).resolve()
            if path.is_file() and any(_is_under(path, root) for root in _safe_roots()):
                return path
    return None


def resolve_library_path(rel_path: str) -> Path | None:
    """A Navidrome song path (relative to its music folder, or an absolute
    path under Navidrome's /music mount) mapped onto PiMedia's music roots.
    Anything that escapes a root or isn't an audio file is refused."""
    rel = (rel_path or "").strip().replace("\\", "/")
    if not rel or "\x00" in rel:
        return None
    if rel.startswith("/music/"):
        rel = rel[len("/music/"):]
    for root in _safe_roots():
        candidate = (root / rel.lstrip("/")).resolve() if not rel.startswith("/") else Path(rel).resolve()
        if _is_under(candidate, root) and candidate.is_file() and _is_audio_candidate(candidate):
            return candidate
    return None


def quarantine_library_path(rel_path: str) -> dict[str, Any]:
    path = resolve_library_path(rel_path)
    if not path:
        raise FileNotFoundError("Song file not found in the music library")
    return quarantine_duplicate(_file_id(path), path=path)


def quarantine_duplicate(file_id: str, path: Path | None = None) -> dict[str, Any]:
    path = path or resolve_file_id(file_id)
    if not path or not path.exists() or not path.is_file():
        raise FileNotFoundError("Duplicate file not found")
    settings = get_settings()
    quarantine = settings.musicreq_base_dir / "quarantine" / "duplicates" / time.strftime("%Y%m%d-%H%M%S")
    quarantine.mkdir(parents=True, exist_ok=True)
    target = quarantine / path.name
    counter = 1
    while target.exists():
        target = quarantine / f"{path.stem}-{counter}{path.suffix}"
        counter += 1
    shutil.move(str(path), str(target))
    _remove_cached_file_id(file_id)
    return {"ok": True, "filename": path.name, "quarantine": str(target)}


def _quarantine_root() -> Path:
    return (get_settings().musicreq_base_dir / "quarantine" / "duplicates").resolve()


def _quarantine_file_id(path: Path) -> str:
    return hashlib.blake2s(str(path.resolve()).encode("utf-8"), digest_size=12).hexdigest()


def _resolve_quarantine_file(file_id: str) -> Path | None:
    file_id = (file_id or "").strip()
    if not file_id:
        return None
    root = _quarantine_root()
    if not root.exists():
        return None
    for path in root.rglob("*"):
        try:
            if not path.is_file() or path.suffix.lower() not in _AUDIO_EXTS:
                continue
            resolved = path.resolve()
            if _quarantine_file_id(resolved) == file_id and _is_under(resolved, root):
                return resolved
        except Exception:
            continue
    return None


def quarantine_items() -> list[dict[str, Any]]:
    root = _quarantine_root()
    if not root.exists():
        return []
    items: list[dict[str, Any]] = []
    for path in root.rglob("*"):
        try:
            if not path.is_file() or path.suffix.lower() not in _AUDIO_EXTS:
                continue
            artist, title, album = _tags(path)
            stat = path.stat()
            rel_parent = str(path.parent.relative_to(root)) if path.parent != root else ""
            items.append({
                "id": _quarantine_file_id(path),
                "filename": path.name,
                "folder": rel_parent,
                "artist": artist,
                "title": clean_youtube_title(title) or title,
                "album": album,
                "size": stat.st_size,
                "mtime": stat.st_mtime,
            })
        except Exception:
            continue
    items.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return items


def delete_quarantine_file(file_id: str) -> dict[str, Any]:
    path = _resolve_quarantine_file(file_id)
    if not path:
        raise FileNotFoundError("Quarantined file not found")
    filename = path.name
    path.unlink()
    try:
        root = _quarantine_root()
        parent = path.parent
        while parent != root and _is_under(parent, root) and not any(parent.iterdir()):
            parent.rmdir()
            parent = parent.parent
    except Exception:
        pass
    return {"ok": True, "filename": filename}


def empty_quarantine() -> dict[str, Any]:
    root = _quarantine_root()
    count = len(quarantine_items())
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True, exist_ok=True)
    return {"ok": True, "deleted": count}


def _repair_title(item: dict[str, Any]) -> str:
    artist = clean_youtube_title(str(item.get("artist") or ""))
    title = clean_youtube_title(str(item.get("title") or ""))
    if artist and title:
        return f"{artist} - {title}"
    return title or clean_youtube_title(str(item.get("filename") or "")) or str(item.get("filename") or "")


def _safe_repair_stem(title: str) -> str:
    clean = clean_youtube_title(title) or title.strip()
    clean = re.sub(r'[\\/:*?"<>|]+', " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean[:120]


async def repair_duplicate(file_id: str, title: str = "") -> dict[str, Any]:
    path = resolve_file_id(file_id)
    if not path or not path.exists() or not path.is_file():
        raise FileNotFoundError("Library file not found")
    if path.suffix.lower() not in _REPAIR_EXTS:
        raise ValueError("Metadata repair supports MP3, FLAC and M4A files")

    artist, old_title, _album = _tags(path)
    fallback_title = f"{artist} - {old_title}" if artist and old_title else old_title
    safe_stem = _safe_repair_stem(title or fallback_title or path.stem)
    target = path
    renamed = False
    if safe_stem:
        candidate = path.with_name(f"{safe_stem}{path.suffix.lower()}")
        if candidate != path:
            if candidate.exists():
                raise FileExistsError("A file with that cleaned name already exists")
            path.rename(candidate)
            target = candidate
            renamed = True

    if safe_stem:
        await write_title_hint(target, safe_stem)
    cover = await tag_audio_file(target)
    cover = await ensure_cover_art(target) or cover
    stat = target.stat()
    new_artist, new_title, album = _tags(target)
    _replace_cached_file_id(file_id, target)
    result = {
        "ok": True,
        "id": _file_id(target),
        "old_id": file_id,
        "filename": target.name,
        "folder": target.parent.name,
        "artist": new_artist,
        "title": clean_youtube_title(new_title) or new_title,
        "album": album,
        "size": stat.st_size,
        "mtime": stat.st_mtime,
        "repairTitle": _repair_title({"artist": new_artist, "title": new_title, "filename": target.name}),
        "renamed": renamed,
        "coverArtAvailable": bool(cover),
    }
    _record_artwork_history(
        "automatic_repair",
        "Automatic artwork repair finished" if cover else "Automatic repair found no artwork",
        result.get("filename") or target.name,
        severity="ok" if cover else "warn",
        updated=1 if cover else 0,
        items=[result],
    )
    return result


def repair_status(file_id: str) -> dict[str, Any]:
    with _REPAIR_LOCK:
        return dict(_REPAIR_STATE.get(file_id) or {"status": "idle"})


def queue_repair(file_id: str, title: str = "") -> dict[str, Any]:
    path = resolve_file_id(file_id)
    if not path or not path.exists() or not path.is_file():
        raise FileNotFoundError("Library file not found in cached music index. Run Scan again.")
    if path.suffix.lower() not in _REPAIR_EXTS:
        raise ValueError("Metadata repair supports MP3, FLAC and M4A files")
    title = (title or "").strip()
    with _REPAIR_LOCK:
        current = _REPAIR_STATE.get(file_id) or {}
        if current.get("status") == "running":
            return {"ok": True, "queued": True, "file_id": file_id, "status": "running"}
        _REPAIR_STATE[file_id] = {
            "status": "running",
            "started_at": time.time(),
            "title": title,
        }

    def _run() -> None:
        try:
            import asyncio as _asyncio
            result = _asyncio.run(repair_duplicate(file_id, title=title))
            scan_requested = False
            try:
                from app.services.media import navidrome as nav
                scan_requested = bool(_asyncio.run(nav.start_scan()))
            except Exception:
                pass
            result["navidromeScanRequested"] = scan_requested
            with _REPAIR_LOCK:
                _REPAIR_STATE[file_id] = {
                    "status": "done",
                    "finished_at": time.time(),
                    "result": result,
                }
        except Exception as e:
            with _REPAIR_LOCK:
                _REPAIR_STATE[file_id] = {
                    "status": "failed",
                    "finished_at": time.time(),
                    "error": str(e)[:240],
                }

    threading.Thread(target=_run, name=f"music-repair-{file_id[:8]}", daemon=True).start()
    return {"ok": True, "queued": True, "file_id": file_id, "status": "running"}


async def normalize_album_tags(artist: str, variants: list[str], target_album: str) -> dict[str, Any]:
    artist_key = _search_text(artist or "")
    variant_keys = {_search_text(v) for v in variants if _search_text(v)}
    target_album = (target_album or "").strip()
    if not artist_key:
        raise ValueError("Artist is required")
    if not variant_keys:
        raise ValueError("Album variants are required")
    if not target_album:
        raise ValueError("Target album is required")

    updated: list[dict[str, Any]] = []
    skipped = 0
    for row in _dedupe_rows(_cache_rows(allow_scan=False)):
        if _search_text(str(row.get("artist") or "")) != artist_key:
            continue
        if _search_text(str(row.get("album") or "")) not in variant_keys:
            continue
        path = Path(str(row.get("path") or "")).resolve()
        if not path.exists() or path.suffix.lower() not in _REPAIR_EXTS:
            skipped += 1
            continue
        if await write_album_hint(path, target_album):
            _replace_cached_file_id(str(row.get("id") or ""), path)
            fresh = _row_for_path(path)
            if fresh:
                updated.append(_public_item(fresh))
        else:
            skipped += 1

    if not updated:
        raise FileNotFoundError("No matching album files were updated")

    scan_requested = False
    try:
        from app.services.media import navidrome as nav
        scan_requested = bool(await nav.start_scan())
    except Exception:
        pass

    return {
        "ok": True,
        "updated": len(updated),
        "skipped": skipped,
        "artist": artist,
        "targetAlbum": target_album,
        "items": updated[:50],
        "navidromeScanRequested": scan_requested,
    }


async def apply_album_cover(source_file_id: str, target_file_ids: list[str]) -> dict[str, Any]:
    source_path = resolve_file_id(source_file_id)
    if not source_path or not source_path.exists() or not source_path.is_file():
        raise FileNotFoundError("Source cover file not found")
    data, source = _cover_blob(source_path)
    if not data:
        raise ValueError("Selected file does not have embedded or folder cover art")

    ids = [str(file_id or "").strip() for file_id in (target_file_ids or []) if str(file_id or "").strip()]
    if not ids:
        raise ValueError("Album files are required")
    ids = list(dict.fromkeys(ids))[:200]

    updated: list[dict[str, Any]] = []
    skipped = 0
    for file_id in ids:
        path = resolve_file_id(file_id)
        if not path or not path.exists() or path.suffix.lower() not in _REPAIR_EXTS:
            skipped += 1
            continue
        if await write_cover_art(path, data):
            _replace_cached_file_id(file_id, path)
            fresh = _row_for_path(path)
            if fresh:
                public = _public_item(fresh)
                cover = _cover_info(path)
                public["cover"] = {k: cover[k] for k in ("present", "source", "width", "height", "square")}
                updated.append(public)
        else:
            skipped += 1

    if not updated:
        raise FileNotFoundError("No album files were updated")

    scan_requested = False
    try:
        from app.services.media import navidrome as nav
        scan_requested = bool(await nav.start_scan())
    except Exception:
        pass
    _record_artwork_history(
        "album_cover",
        "Album cover unified",
        f"{len(updated)} track{'s' if len(updated) != 1 else ''} updated",
        severity="ok",
        updated=len(updated),
        items=updated,
        source=source,
    )
    return {
        "ok": True,
        "updated": len(updated),
        "skipped": skipped,
        "source": source,
        "sourceFileId": source_file_id,
        "items": updated[:50],
        "navidromeScanRequested": scan_requested,
    }


async def search_artwork(query: str, limit: int = 8) -> dict[str, Any]:
    candidates = await artwork_candidates(query, limit=limit)
    return {"ok": True, "query": query, "items": candidates}


def _album_target_file_ids(album: dict[str, Any]) -> list[str]:
    if not isinstance(album, dict):
        return []
    artist_key = _search_text(str(album.get("artist") or ""))
    album_key = _search_text(str(album.get("album") or ""))
    folder_key = _search_text(str(album.get("folder") or ""))
    if not album_key and not folder_key:
        return []
    ids: list[str] = []
    for row in _dedupe_rows(_cache_rows(allow_scan=False)):
        row_artist = _search_text(str(row.get("artist") or ""))
        row_album = _search_text(str(row.get("album") or ""))
        row_folder = _search_text(str(row.get("folder") or ""))
        if artist_key and row_artist and row_artist != artist_key:
            continue
        if album_key and row_album == album_key:
            ids.append(str(row.get("id") or ""))
        elif folder_key and row_folder == folder_key:
            ids.append(str(row.get("id") or ""))
    return [file_id for file_id in dict.fromkeys(ids) if file_id]


async def apply_artwork_url(
    image_url: str,
    target_file_ids: list[str],
    *,
    album: dict[str, Any] | None = None,
    apply_scope: str = "",
    artist_hint: str = "",
    title_hint: str = "",
    album_hint: str = "",
) -> dict[str, Any]:
    ids = [str(file_id or "").strip() for file_id in (target_file_ids or []) if str(file_id or "").strip()]
    if str(apply_scope or "").lower() in {"album", "split_album"}:
        album_ids = _album_target_file_ids(album or {})
        if album_ids:
            ids = album_ids
    ids = list(dict.fromkeys(ids))[:200]
    if not ids:
        raise ValueError("Select at least one song to update")
    data, mime = await fetch_artwork_url(image_url)
    updated: list[dict[str, Any]] = []
    details: list[dict[str, Any]] = []
    skipped = 0
    metadata_updates = 0
    artist_hint = (artist_hint or "").strip()
    title_hint = (title_hint or "").strip()
    album_hint = (album_hint or "").strip()
    for file_id in ids:
        path = resolve_file_id(file_id)
        if not path or not path.exists() or path.suffix.lower() not in _REPAIR_EXTS:
            skipped += 1
            continue
        before_artist, before_title, before_album = _tags(path)
        before_cover = _cover_info(path)
        try:
            if any([artist_hint, title_hint, album_hint]) and await write_metadata_hints(
                path,
                artist=artist_hint,
                title=title_hint,
                album=album_hint,
            ):
                metadata_updates += 1
        except Exception:
            pass
        if await write_cover_art(path, data):
            _replace_cached_file_id(file_id, path)
            fresh = _row_for_path(path)
            if fresh:
                public = _public_item(fresh)
                cover = _cover_info(path)
                public["cover"] = {k: cover[k] for k in ("present", "source", "width", "height", "square")}
                updated.append(public)
                details.append({
                    "id": public.get("id") or file_id,
                    "filename": public.get("filename") or path.name,
                    "artistBefore": before_artist,
                    "artistAfter": public.get("artist") or "",
                    "titleBefore": clean_youtube_title(before_title) or before_title,
                    "titleAfter": public.get("title") or "",
                    "albumBefore": before_album,
                    "albumAfter": public.get("album") or "",
                    "coverBefore": {k: before_cover.get(k) for k in ("present", "source", "width", "height", "square", "hash")},
                    "coverAfter": {k: cover.get(k) for k in ("present", "source", "width", "height", "square", "hash")},
                    "metadataChanged": any([
                        (clean_youtube_title(before_title) or before_title) != (public.get("title") or ""),
                        (before_album or "") != (public.get("album") or ""),
                        (before_artist or "") != (public.get("artist") or ""),
                    ]),
                    "coverChanged": (before_cover.get("hash") or "") != (cover.get("hash") or ""),
                })
        else:
            skipped += 1

    if not updated:
        raise FileNotFoundError("No songs were updated")

    scan_requested = False
    try:
        from app.services.media import navidrome as nav
        scan_requested = bool(await nav.start_scan())
    except Exception:
        pass
    _record_artwork_history(
        "manual_artwork",
        "Manual artwork applied",
        f"{len(updated)} track{'s' if len(updated) != 1 else ''} updated" + (f" · {metadata_updates} metadata change{'s' if metadata_updates != 1 else ''}" if metadata_updates else ""),
        severity="ok",
        updated=len(updated),
        items=updated,
        source=image_url,
        details=details,
    )
    return {
        "ok": True,
        "updated": len(updated),
        "skipped": skipped,
        "source": image_url,
        "mime": mime,
        "metadataUpdated": metadata_updates,
        "items": updated[:50],
        "navidromeScanRequested": scan_requested,
    }


def queue_artwork_url(
    image_url: str,
    target_file_ids: list[str],
    *,
    album: dict[str, Any] | None = None,
    apply_scope: str = "",
    artist_hint: str = "",
    title_hint: str = "",
    album_hint: str = "",
) -> dict[str, Any]:
    image_url = (image_url or "").strip()
    ids = [str(file_id or "").strip() for file_id in (target_file_ids or []) if str(file_id or "").strip()]
    if not image_url:
        raise ValueError("Artwork image URL is required")
    if not ids and str(apply_scope or "").lower() not in {"album", "split_album"}:
        raise ValueError("Select at least one song to update")
    job_seed = f"{image_url}|{'|'.join(ids)}|{time.time()}"
    job_id = hashlib.blake2s(job_seed.encode("utf-8"), digest_size=8).hexdigest()
    with _ARTWORK_APPLY_LOCK:
        if len(_ARTWORK_APPLY_RUNNING) >= 2:
            raise ValueError("Artwork updates are already running. Wait for the current update to finish.")
        _ARTWORK_APPLY_RUNNING.add(job_id)

    def _run() -> None:
        try:
            import asyncio as _asyncio
            _asyncio.run(apply_artwork_url(
                image_url,
                ids,
                album=album,
                apply_scope=apply_scope,
                artist_hint=artist_hint,
                title_hint=title_hint,
                album_hint=album_hint,
            ))
        except Exception as e:
            _record_artwork_history(
                "manual_artwork",
                "Manual artwork failed",
                str(e)[:240],
                severity="bad",
                updated=0,
                source=image_url,
            )
        finally:
            with _ARTWORK_APPLY_LOCK:
                _ARTWORK_APPLY_RUNNING.discard(job_id)

    threading.Thread(target=_run, name=f"music-artwork-apply-{job_id[:8]}", daemon=True).start()
    return {"ok": True, "queued": True, "job_id": job_id, "status": "running"}


async def update_track_metadata(file_id: str, *, artist: str = "", title: str = "", album: str = "") -> dict[str, Any]:
    path = resolve_file_id(file_id)
    if not path or not path.exists() or not path.is_file():
        raise FileNotFoundError("Library file not found in cached music index. Run Scan again.")
    if path.suffix.lower() not in _REPAIR_EXTS:
        raise ValueError("Metadata repair supports MP3, FLAC and M4A files")
    before_artist, before_title, before_album = _tags(path)
    if not await write_metadata_hints(path, artist=artist, title=title, album=album):
        raise ValueError("No metadata fields were updated")
    _replace_cached_file_id(file_id, path)
    fresh = _row_for_path(path)
    public = _public_item(fresh) if fresh else {
        "id": _file_id(path),
        "filename": path.name,
        "artist": artist,
        "title": title,
        "album": album,
    }
    scan_requested = False
    try:
        from app.services.media import navidrome as nav
        scan_requested = bool(await nav.start_scan())
    except Exception:
        pass
    _record_artwork_history(
        "metadata",
        "Metadata updated",
        public.get("filename") or path.name,
        severity="ok",
        updated=1,
        items=[public],
        details=[{
            "id": public.get("id") or file_id,
            "filename": public.get("filename") or path.name,
            "artistBefore": before_artist,
            "artistAfter": public.get("artist") or "",
            "titleBefore": clean_youtube_title(before_title) or before_title,
            "titleAfter": public.get("title") or "",
            "albumBefore": before_album,
            "albumAfter": public.get("album") or "",
            "metadataChanged": True,
            "coverChanged": False,
        }],
    )
    return {
        "ok": True,
        "updated": 1,
        "item": public,
        "navidromeScanRequested": scan_requested,
    }
