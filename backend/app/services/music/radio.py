"""Song radio started on purpose from a song ("Start radio").

Two modes, picked by the listener:
  * "mix": songs already in their library (the autoplay radio) mixed with
    new songs they do not have yet, one after the other.
  * "new": only songs that are not in their library.

New songs come from the seeded recommendation flow (similar tracks and
similar artists, checked against the listener's Navidrome library) and play
through a YouTube preview, so only songs with a preview are returned.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from app.services.music import autoplay
from app.services.music import recommendations as recs

logger = logging.getLogger("music.radio")

MODES = {"mix", "new"}
_PREVIEW_WAIT_SECONDS = 14.0


def _new_entry(item: dict[str, Any], preview: dict[str, Any]) -> dict[str, Any]:
    track = item.get("track") or {}
    return {
        "kind": "new",
        "recommendationId": item.get("id") or "",
        "title": track.get("name") or "",
        "artist": (item.get("artist") or {}).get("name") or "",
        "album": (item.get("album") or {}).get("name") or "",
        "duration": int(track.get("duration") or preview.get("duration") or 0),
        "artworkUrl": item.get("artworkUrl") or preview.get("thumbnailUrl") or "",
        "reason": item.get("reason") or "New for you",
        "preview": preview,
    }


async def _ensure_preview(item: dict[str, Any]) -> dict[str, Any]:
    """Reuse a lookup the recommendation flow already started, else start one."""
    state = recs.preview_state_for_item(item)
    if state.get("status") in {"available", "unavailable"}:
        return state
    artist = (item.get("artist") or {}).get("name") or ""
    track = (item.get("track") or {}).get("name") or ""
    key = recs.song_key(artist, track, (item.get("album") or {}).get("name") or "")
    task = recs._PREVIEW_TASKS.get(key)
    if task is not None and not task.done():
        try:
            return await asyncio.shield(task)
        except Exception:
            return recs.preview_state_for_item(item)
    return await recs.lookup_preview(item)


async def _new_songs(claims: dict[str, Any], *, title: str, artist: str, album: str,
                     exclude: set[str], limit: int) -> list[dict[str, Any]]:
    if not artist or not title:
        return []
    payload = await recs.generate_from_seed(claims, {"type": "track", "artist": artist, "track": title, "album": album})
    candidates: list[dict[str, Any]] = []
    for section in payload.get("sections") or []:
        for item in section.get("items") or []:
            if item.get("type") != "track" or item.get("libraryStatus") not in (None, "missing"):
                continue
            ident = recs.song_key((item.get("artist") or {}).get("name") or "", (item.get("track") or {}).get("name") or "")
            if item.get("id") in exclude or ident in exclude:
                continue
            candidates.append(item)
    candidates = candidates[: max(limit * 2, 6)]
    if not candidates:
        return []
    tasks = [asyncio.ensure_future(_ensure_preview(item)) for item in candidates]
    done, pending = await asyncio.wait(tasks, timeout=_PREVIEW_WAIT_SECONDS)
    for task in pending:
        # The lookup keeps filling the shared preview cache in the background,
        # so the next refill can use it.
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    out: list[dict[str, Any]] = []
    for item, task in zip(candidates, tasks):
        if task not in done or task.cancelled() or task.exception() is not None:
            continue
        preview = task.result() or {}
        if preview.get("status") == "available" and (preview.get("url") or preview.get("videoId")):
            if not preview.get("url"):
                preview = {**preview, "url": f"https://www.youtube.com/watch?v={preview['videoId']}"}
            out.append(_new_entry(item, preview))
        if len(out) >= limit:
            break
    return out


def interleave(library: list[dict[str, Any]], new: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """Alternate library and new songs, starting with a new one."""
    out: list[dict[str, Any]] = []
    li = ni = 0
    while len(out) < limit and (li < len(library) or ni < len(new)):
        if ni < len(new):
            out.append(new[ni]); ni += 1
        if len(out) < limit and li < len(library):
            out.append(library[li]); li += 1
    return out


async def build(claims: dict[str, Any], *, song_id: str = "", title: str = "", artist: str = "", album: str = "",
                mode: str = "mix", exclude: set[str] | None = None, limit: int = 12,
                user: Optional[str] = None, password: Optional[str] = None) -> dict[str, Any]:
    mode = mode if mode in MODES else "mix"
    limit = max(1, min(int(limit or 12), 30))
    exclude = set(exclude or set())

    async def library_part() -> dict[str, Any]:
        if mode != "mix":
            return {"seed": None, "items": []}
        try:
            return await autoplay.similar_songs(song_id, limit=limit, exclude=exclude, title=title, artist=artist,
                                                album=album, user=user, password=password)
        except Exception as exc:
            logger.info("radio library songs failed: %s", exc)
            return {"seed": None, "items": []}

    async def new_part() -> list[dict[str, Any]]:
        try:
            return await _new_songs(claims, title=title, artist=artist, album=album, exclude=exclude,
                                    limit=limit if mode == "new" else max(1, limit // 2))
        except Exception as exc:
            logger.info("radio new songs failed: %s", exc)
            return []

    lib, new = await asyncio.gather(library_part(), new_part())
    library = [{**song, "kind": "library"} for song in lib.get("items") or []]
    items = interleave(library, new, limit) if mode == "mix" else new[:limit]
    return {"mode": mode, "seed": {"id": song_id, "title": title, "artist": artist}, "items": items}
