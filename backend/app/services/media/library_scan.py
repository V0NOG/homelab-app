"""
Recently-added scans for library roots that aren't tracked by Jellyfin or
Navidrome (Books, Audiobooks). Reads filesystem mtimes and returns a
flat, JSON-serializable list of items sorted newest-first.
"""
from __future__ import annotations

import heapq
import stat
import logging
import re
from pathlib import Path
from typing import Iterable

logger = logging.getLogger("services.library_scan")

_BOOK_EXTS = {
    ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".txt", ".html", ".htm",
    ".doc", ".docx", ".rtf", ".fb2", ".djvu", ".cbz", ".cbr",
}
_AUDIOBOOK_EXTS = {".m4b", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".opus"}


def _scan(root: Path, exts: set[str], limit: int) -> list[dict]:
    if not limit or not root.is_dir():
        return []

    def candidates():
        for p in root.rglob("*"):
            if p.suffix.lower() not in exts:
                continue
            try:
                info = p.stat()
                if stat.S_ISREG(info.st_mode):
                    yield info.st_mtime, p, info.st_size
            except OSError:
                continue

    try:
        # Keep equal timestamps in traversal order, including at the cutoff.
        if limit > 0:
            found = heapq.nlargest(limit, candidates(), key=lambda row: row[0])
        else:
            found = sorted(candidates(), key=lambda row: row[0], reverse=True)[:limit]
    except Exception as e:
        logger.debug("scan failed root=%s: %s", root, e)
        return []
    out: list[dict] = []
    for mtime, p, size in found:
        try:
            rel = str(p.relative_to(root))
        except Exception:
            rel = p.name
        out.append({
            "name": p.stem,
            "filename": p.name,
            "rel": rel,
            "size": size,
            "mtime": mtime,
            "ext": p.suffix.lower().lstrip("."),
            "parent": p.parent.name if p.parent != root else "",
        })
    return out


def _dedup_by_parent(items: list[dict]) -> list[dict]:
    """Audiobook libraries usually have many tiny files per book under one
    folder. Collapse those to a single entry per parent folder, keyed by
    the newest file in the folder."""
    seen: dict[str, dict] = {}
    out: list[dict] = []
    for it in items:
        parent = it.get("parent") or it["name"]
        if parent in seen:
            continue
        seen[parent] = it
        out.append({**it, "name": parent or it["name"]})
    return out


def recent_books(root: Path, limit: int = 12) -> list[dict]:
    """Books are typically single-file per title — return as-is."""
    return _scan(root, _BOOK_EXTS, limit)


def recent_audiobooks(root: Path, limit: int = 12) -> list[dict]:
    """Return playable audiobook records, newest first."""
    return audiobook_library(root, limit)


def _natural_key(value: str) -> list[object]:
    return [int(part) if part.isdigit() else part.casefold() for part in re.split(r"(\d+)", value)]


def _audiobook_cover_url(book_id: str, mtime: float) -> str:
    from app.services.books.audiobook_covers import cover_url

    return cover_url(book_id, mtime)


def audiobook_library(root: Path, limit: int = 120, visible_paths: set[str] | None = None) -> list[dict]:
    """Group an audiobook folder into a book with its ordered playable tracks.

    A single-file audiobook at the library root remains its own book. Paths are
    always relative to ``root`` so the streaming endpoint can validate them.
    """
    if not root.is_dir():
        return []
    grouped: dict[str, list[tuple[float, Path, int]]] = {}
    try:
        for path in root.rglob("*"):
            try:
                if path.suffix.lower() not in _AUDIOBOOK_EXTS:
                    continue
                if visible_paths is not None and str(path.relative_to(root)) not in visible_paths:
                    continue
                info = path.stat()
                if not stat.S_ISREG(info.st_mode):
                    continue
                rel_parent = path.parent.relative_to(root)
                group_key = str(rel_parent) if str(rel_parent) != "." else f"__file__:{path.name}"
                grouped.setdefault(group_key, []).append((info.st_mtime, path, info.st_size))
            except Exception:
                continue
    except Exception as exc:
        logger.debug("audiobook scan failed root=%s: %s", root, exc)
        return []

    books: list[dict] = []
    for group_key, files in grouped.items():
        files.sort(key=lambda row: _natural_key(row[1].name))
        tracks: list[dict] = []
        total_size = 0
        newest = 0.0
        for index, (mtime, path, size) in enumerate(files):
            try:
                rel = str(path.relative_to(root))
            except Exception:
                continue
            total_size += size
            newest = max(newest, mtime)
            tracks.append({
                "id": rel,
                "title": path.stem,
                "filename": path.name,
                "rel": rel,
                "size": size,
                "mtime": mtime,
                "ext": path.suffix.lower().lstrip("."),
                "index": index,
            })
        if not tracks:
            continue
        first = tracks[0]
        single_at_root = group_key.startswith("__file__:")
        name = Path(first["filename"]).stem if single_at_root else Path(group_key).name
        books.append({
            "id": group_key,
            "name": name,
            "title": name,
            "filename": first["filename"],
            "rel": first["rel"],
            "size": total_size,
            "mtime": newest,
            "ext": first["ext"],
            "parent": "" if single_at_root else name,
            "track_count": len(tracks),
            "tracks": tracks,
            "cover_url": _audiobook_cover_url(group_key, newest),
        })
    books.sort(key=lambda item: float(item.get("mtime") or 0), reverse=True)
    return books[:max(0, limit)]
