"""Chapter lists for library audiobooks.

PiMedia streams audiobook files straight from disk, so the player only knew
about files. A single .m4b holds a whole book with its chapters inside, and a
folder of mp3s is usually one file per chapter. This module returns one
chapter list in whole-book time for either case:

1. Audiobookshelf, when it is configured and knows the book (it may hold
   chapters a user edited there).
2. Chapters embedded in the files (m4b/m4a chapter atoms, mp3 CHAP frames),
   read with ffprobe.
3. One chapter per file.

Each chapter also says which file it starts in and where, so the player can
seek to it. Results are cached per book until its files change.
"""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

from app.config import get_settings

logger = logging.getLogger("services.media.audiobook_chapters")

_CACHE: dict[str, tuple[str, dict[str, Any]]] = {}
_ABS_ITEMS: dict[str, Any] = {"at": 0.0, "items": {}}
_ABS_ITEMS_TTL = 300.0


def _probe(path: Path) -> dict[str, Any]:
    """Duration and embedded chapters of one file (seconds, file time)."""
    duration = 0.0
    chapters: list[dict[str, Any]] = []
    title = ""
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            out = subprocess.run(
                [ffprobe, "-v", "quiet", "-print_format", "json", "-show_chapters", "-show_format", str(path)],
                capture_output=True, timeout=30, check=False,
            )
            data = json.loads(out.stdout or b"{}")
            fmt = data.get("format") or {}
            duration = float(fmt.get("duration") or 0) or 0.0
            title = str((fmt.get("tags") or {}).get("title") or "").strip()
            for row in data.get("chapters") or []:
                try:
                    start = float(row.get("start_time") or 0)
                    end = float(row.get("end_time") or 0)
                except (TypeError, ValueError):
                    continue
                tags = row.get("tags") or {}
                chapters.append({"start": start, "end": end, "title": str(tags.get("title") or "").strip()})
        except Exception as exc:  # a broken file must not break the book
            logger.debug("ffprobe failed for %s: %s", path.name, exc)
    if not duration:
        try:
            import mutagen

            info = mutagen.File(str(path))
            duration = float(getattr(getattr(info, "info", None), "length", 0) or 0)
        except Exception:
            duration = 0.0
    return {"duration": duration, "chapters": chapters, "title": title}


def _clean_file_title(name: str) -> str:
    return Path(name).stem.replace("_", " ").strip()


def _from_files(tracks: list[dict[str, Any]], probes: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    chapters: list[dict[str, Any]] = []
    embedded = False
    offset = 0.0
    for index, (track, probe) in enumerate(zip(tracks, probes)):
        duration = float(probe.get("duration") or 0)
        rows = [row for row in probe.get("chapters") or [] if row["end"] > row["start"]]
        # One embedded chapter covering the whole file adds nothing over the file.
        if len(rows) > 1 or (rows and len(tracks) == 1 and rows[0]["title"]):
            embedded = True
            for row in rows:
                chapters.append({
                    "title": row["title"],
                    "start": offset + row["start"],
                    "end": offset + (min(row["end"], duration) if duration else row["end"]),
                    "track_index": index,
                    "track_start": row["start"],
                })
        else:
            chapters.append({
                "title": (rows[0]["title"] if rows and rows[0]["title"] else "") or (probe.get("title") if len(tracks) > 1 else "") or _clean_file_title(track["filename"]),
                "start": offset,
                "end": offset + duration,
                "track_index": index,
                "track_start": 0.0,
            })
        offset += duration
    return ("embedded" if embedded else "files"), chapters


async def _abs_item_for(book_id: str) -> dict[str, Any] | None:
    from app.services.media import audiobookshelf

    if not audiobookshelf.configured():
        return None
    settings = get_settings()
    base = settings.audiobookshelf_url.rstrip("/")
    headers = {"Authorization": f"Bearer {settings.audiobookshelf_api_token}"}
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
            if time.monotonic() - float(_ABS_ITEMS["at"]) > _ABS_ITEMS_TTL:
                r = await client.get(f"{base}/api/libraries/{settings.audiobookshelf_library_id}/items", headers=headers, params={"limit": 0, "minified": 1})
                if r.status_code >= 400:
                    return None
                results = (r.json() or {}).get("results") or []
                _ABS_ITEMS["items"] = {
                    str(row.get("relPath") or "").strip("/"): row.get("id")
                    for row in results if isinstance(row, dict) and row.get("id")
                }
                _ABS_ITEMS["at"] = time.monotonic()
            key = book_id.split(":", 1)[1] if book_id.startswith("__file__:") else book_id
            item_id = _ABS_ITEMS["items"].get(key.strip("/"))
            if not item_id:
                return None
            r = await client.get(f"{base}/api/items/{item_id}", headers=headers, params={"expanded": 1})
            if r.status_code >= 400:
                return None
            return r.json()
    except Exception as exc:
        logger.debug("Audiobookshelf chapter lookup failed: %s", type(exc).__name__)
        return None


def _from_abs(item: dict[str, Any], tracks: list[dict[str, Any]], probes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    media = item.get("media") or {}
    raw = [row for row in media.get("chapters") or [] if isinstance(row, dict)]
    if not raw:
        return []
    # Where each of our files starts in book time. Prefer the file lengths we
    # measured; Audiobookshelf's track list only fills gaps.
    abs_tracks = {
        str((row.get("metadata") or {}).get("filename") or ""): row
        for row in media.get("tracks") or [] if isinstance(row, dict)
    }
    offsets: list[float] = []
    offset = 0.0
    for track, probe in zip(tracks, probes):
        offsets.append(offset)
        duration = float(probe.get("duration") or 0) or float((abs_tracks.get(track["filename"]) or {}).get("duration") or 0)
        offset += duration
    chapters: list[dict[str, Any]] = []
    for row in raw:
        try:
            start, end = float(row.get("start") or 0), float(row.get("end") or 0)
        except (TypeError, ValueError):
            continue
        index = 0
        for i, track_offset in enumerate(offsets):
            if start + 0.5 >= track_offset:
                index = i
        chapters.append({
            "title": str(row.get("title") or "").strip(),
            "start": start,
            "end": end,
            "track_index": index,
            "track_start": max(0.0, start - offsets[index]) if offsets else start,
        })
    return chapters


def _signature(tracks: list[dict[str, Any]]) -> str:
    return "|".join(f"{t['rel']}:{t['size']}:{int(t['mtime'])}" for t in tracks)


async def chapters_for(book_id: str, tracks: list[dict[str, Any]], root: Path) -> dict[str, Any]:
    """Chapters for one library book. ``tracks`` come from the library scan
    (ordered, with ``rel``, ``filename``, ``size`` and ``mtime``)."""
    signature = _signature(tracks)
    cached = _CACHE.get(book_id)
    if cached and cached[0] == signature:
        return cached[1]
    probes = [await asyncio.to_thread(_probe, root / track["rel"]) for track in tracks]
    source, chapters = _from_files(tracks, probes)
    item = await _abs_item_for(book_id)
    if item:
        abs_chapters = _from_abs(item, tracks, probes)
        if abs_chapters:
            source, chapters = "audiobookshelf", abs_chapters
    for number, row in enumerate(chapters, 1):
        row["index"] = number - 1
        if not row["title"]:
            row["title"] = f"Chapter {number}"
    offset = 0.0
    files = []
    for track, probe in zip(tracks, probes):
        duration = float(probe.get("duration") or 0)
        files.append({"rel": track["rel"], "duration": duration, "offset": offset})
        offset += duration
    result = {"book_id": book_id, "source": source, "duration": offset, "chapters": chapters, "tracks": files}
    if len(_CACHE) > 200:
        _CACHE.clear()
    _CACHE[book_id] = (signature, result)
    return result
