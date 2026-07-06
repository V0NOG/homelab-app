from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from app.config import get_settings
from app.services.manga import store
from app.services.manga.sources import registry

logger = logging.getLogger("services.manga.updater")


def _chapter_value(value: Any) -> float:
    try:
        return float(str(value or "").strip())
    except Exception:
        return -1.0


def pick_latest(results: list[dict[str, Any]]) -> dict[str, Any]:
    ok = [row for row in results if row.get("ok") and row.get("latest_chapter")]
    if not ok:
        return {}
    return max(ok, key=lambda row: (_chapter_value(row.get("latest_chapter")), str(row.get("published_at") or "")))


async def check_library_item(owner: str, library_id: int) -> dict[str, Any]:
    item = store.get_library_item(owner, library_id)
    if not item:
        raise KeyError("Library item not found")

    sources = registry.enabled_source_keys()
    if item["source"] not in sources:
        sources.insert(0, item["source"])

    candidates: list[tuple[str, str]] = [(item["source"], item["source_id"])]
    for source in sources:
        if source == item["source"]:
            continue
        try:
            matches = await registry.SOURCES[source].search(item["title"], limit=3)
            if matches:
                candidates.append((source, matches[0].source_id))
                store.upsert_source_mapping(item["source"], item["source_id"], source, matches[0].source_id, matches[0].title, 0.6)
        except Exception as exc:
            msg = f"mapping search failed: {exc}"
            logger.warning("manga mapping failed owner=%s library_id=%s source=%s: %s", owner, library_id, source, exc)
            result = {"source": source, "source_id": "", "ok": False, "message": msg}
            store.record_check(owner, library_id, source, "", result, False, msg)

    results: list[dict[str, Any]] = []
    seen_candidates: set[tuple[str, str]] = set()
    for source, source_id in candidates:
        if not source_id or (source, source_id) in seen_candidates:
            continue
        seen_candidates.add((source, source_id))
        try:
            latest = await registry.check_latest_for_mapping(source, source_id)
            latest["ok"] = True
            results.append(latest)
            store.record_check(owner, library_id, source, source_id, latest, True)
        except Exception as exc:
            msg = str(exc)
            logger.warning("manga update check failed owner=%s library_id=%s source=%s: %s", owner, library_id, source, msg)
            result = {"source": source, "source_id": source_id, "ok": False, "message": msg}
            results.append(result)
            store.record_check(owner, library_id, source, source_id, result, False, msg)

    latest = pick_latest(results)
    updated = store.update_library_latest(owner, library_id, latest) if latest else item
    return {
        "item": updated,
        "results": results,
        "latest": latest,
        "has_update": _chapter_value(latest.get("latest_chapter")) > _chapter_value(item.get("current_chapter")) if latest else False,
    }


async def check_owner_library(owner: str, stale_seconds: int | None = None) -> dict[str, Any]:
    interval = stale_seconds if stale_seconds is not None else max(300, int(get_settings().manga_update_interval_seconds or 21600))
    now = int(time.time())
    items = [
        item for item in store.list_library(owner)
        if now - int(item.get("last_checked_at") or 0) >= interval
    ]
    checked = []
    for item in items:
        checked.append(await check_library_item(owner, int(item["id"])))
        await asyncio.sleep(0.5)
    return {"checked": checked, "count": len(checked)}


async def update_loop() -> None:
    interval = max(1800, int(get_settings().manga_update_interval_seconds or 21600))
    while True:
        await asyncio.sleep(interval)
        for owner in store.list_owners():
            try:
                await check_owner_library(owner)
            except Exception as exc:
                logger.warning("manga scheduled update failed owner=%s: %s", owner, exc)
