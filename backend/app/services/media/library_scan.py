"""
Recently-added scans for library roots that aren't tracked by Jellyfin or
Navidrome (Books, Audiobooks). Reads filesystem mtimes and returns a
flat, JSON-serializable list of items sorted newest-first.
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Iterable

logger = logging.getLogger("services.library_scan")

_BOOK_EXTS = {
    ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".txt", ".html", ".htm",
    ".doc", ".docx", ".rtf", ".fb2", ".djvu", ".cbz", ".cbr",
}
_AUDIOBOOK_EXTS = {".m4b", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".opus"}


def _scan(root: Path, exts: set[str], limit: int) -> list[dict]:
    if not root.exists() or not root.is_dir():
        return []
    found: list[tuple[float, Path]] = []
    try:
        for p in root.rglob("*"):
            try:
                if not p.is_file() or p.suffix.lower() not in exts:
                    continue
                found.append((p.stat().st_mtime, p))
            except Exception:
                continue
    except Exception as e:
        logger.debug("scan failed root=%s: %s", root, e)
        return []
    found.sort(key=lambda x: x[0], reverse=True)
    out: list[dict] = []
    for mtime, p in found[:limit]:
        try:
            rel = str(p.relative_to(root))
        except Exception:
            rel = p.name
        try:
            size = p.stat().st_size
        except Exception:
            size = 0
        # For audiobooks: collapse multi-file books to their parent folder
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
    """Audiobooks may be chapter-split; collapse to one entry per folder."""
    raw = _scan(root, _AUDIOBOOK_EXTS, limit * 4)
    return _dedup_by_parent(raw)[:limit]
