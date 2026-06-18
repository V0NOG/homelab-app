from __future__ import annotations

import hashlib
import json
import re
import shutil
import threading
import time
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from mutagen import File as MutagenFile

from app.config import get_settings
from app.services.music.tagger import ensure_cover_art, tag_audio_file, write_title_hint
from app.services.music.track_identity import canonicalize, clean_youtube_title

_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}
_REPAIR_EXTS = {".mp3", ".flac", ".m4a"}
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


def _file_id(path: Path) -> str:
    return hashlib.blake2s(str(path.resolve()).encode("utf-8"), digest_size=12).hexdigest()


def _safe_roots() -> list[Path]:
    settings = get_settings()
    roots = [settings.final_music_dir, settings.user_media_root]
    return [r.resolve() for r in roots if r and r.exists()]


def _cache_file() -> Path:
    return get_settings().musicreq_base_dir / "cache" / "music_library_index.json"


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
    return {
        "id": item["id"],
        "filename": item["filename"],
        "folder": item["folder"],
        "artist": item.get("artist") or "",
        "title": item.get("title") or "",
        "album": item.get("album") or "",
        "size": item.get("size") or 0,
        "mtime": item.get("mtime") or 0,
        "repairTitle": _repair_title(item),
        "repairSupported": Path(item.get("filename") or "").suffix.lower() in _REPAIR_EXTS,
    }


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
    limit = max(1, min(limit, 100))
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


def quarantine_duplicate(file_id: str) -> dict[str, Any]:
    path = resolve_file_id(file_id)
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
    return {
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
