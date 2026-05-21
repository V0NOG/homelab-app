"""
In-memory download queue with JSON persistence and Transmission polling.
"""
import asyncio
import json
import logging
import re
import secrets
import shutil
import time
import unicodedata
from pathlib import Path
from typing import Any, Optional

from app.config import get_settings
from app.services.torrent import transmission

logger = logging.getLogger("torrent.queue")

QUEUE_MAX_ITEMS = 200
_POLL_INTERVAL = 5  # seconds between status polls

_FORBIDDEN_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

# ── In-memory state ───────────────────────────────────────────────────────────
_queue: dict[str, dict[str, Any]] = {}
_order: list[str] = []
_btih_index: dict[str, str] = {}   # info_hash -> queue id
_lock = asyncio.Lock()
# ─────────────────────────────────────────────────────────────────────────────


def _safe_title(title: str, max_len: int = 80) -> str:
    t = (title or "").strip()
    if not t:
        return "untitled"
    t = unicodedata.normalize("NFKC", t)
    t = _FORBIDDEN_CHARS_RE.sub(" ", t)
    t = " ".join(t.split()).rstrip(" .")
    return (t[:max_len] or "untitled")


def _persist_file() -> Path:
    settings = get_settings()
    return settings.staging_base_dir / "queue_state.json"


def _save_sync() -> None:
    try:
        f = _persist_file()
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps({"queue": _queue, "order": _order}, default=str))
        tmp.replace(f)
    except Exception as e:
        logger.warning("Queue save failed: %s", e)


def load() -> None:
    global _queue, _order
    try:
        f = _persist_file()
        if not f.exists():
            return
        data = json.loads(f.read_text())
        _queue = data.get("queue", {})
        _order = data.get("order", [])
        for entry in _queue.values():
            if entry.get("status") in ("downloading", "queued", "processing"):
                entry["status"] = "failed"
                entry["error"] = "Service restarted — please re-queue"
        for entry in _queue.values():
            btih = entry.get("info_hash")
            if btih:
                _btih_index[btih] = entry["id"]
        logger.info("Loaded %d queue entries from disk", len(_queue))
    except Exception as e:
        logger.warning("Queue load failed: %s", e)


def all_items() -> list[dict[str, Any]]:
    return [_queue[qid] for qid in _order if qid in _queue]


def get_item(qid: str) -> Optional[dict[str, Any]]:
    return _queue.get(qid)


async def add(title: str, magnet: str, info_hash: str, category: str, requested_by: str = "") -> dict[str, Any]:
    async with _lock:
        settings = get_settings()

        # Block duplicates only for active entries; allow re-queue of failed/done/cancelled
        if info_hash and info_hash in _btih_index:
            existing_id = _btih_index[info_hash]
            if existing_id in _queue:
                existing = _queue[existing_id]
                if existing.get("status") not in ("failed", "done", "cancelled"):
                    return existing
                # Stale entry — remove it so we can create a fresh one
                _btih_index.pop(info_hash, None)

        qid = secrets.token_hex(8)
        staging_dir = settings.staging_base_dir / f"{qid}_{_safe_title(title)}"

        entry: dict[str, Any] = {
            "id": qid,
            "title": title,
            "magnet": magnet,
            "info_hash": info_hash,
            "category": category,
            "staging_dir": str(staging_dir),
            "transmission_id": None,
            "status": "queued",
            "progress": 0.0,
            "rate_download_kib": None,
            "rate_upload_kib": None,
            "eta": None,
            "error": None,
            "requested_by": requested_by,
            "created_at": int(time.time()),
            "updated_at": int(time.time()),
        }
        _queue[qid] = entry
        _order.insert(0, qid)
        if info_hash:
            _btih_index[info_hash] = qid

        # Trim old entries
        if len(_order) > QUEUE_MAX_ITEMS:
            for old_id in _order[QUEUE_MAX_ITEMS:]:
                old = _queue.pop(old_id, None)
                if old and old.get("info_hash"):
                    _btih_index.pop(old["info_hash"], None)
            del _order[QUEUE_MAX_ITEMS:]

        _save_sync()

        # Start download in background (don't hold the lock)
        asyncio.create_task(_start_download(qid))

    return entry


async def _start_download(qid: str) -> None:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        staging_dir = Path(entry["staging_dir"])

    try:
        # Check free space
        settings = get_settings()
        stat = shutil.disk_usage(settings.staging_base_dir if settings.staging_base_dir.exists() else "/")
        free_gb = stat.free / (1024**3)
        if free_gb < settings.min_free_gb:
            await _update(qid, "failed", error=f"Insufficient disk space: {free_gb:.1f}GB free")
            return

        staging_dir.mkdir(parents=True, exist_ok=True)
        out = await transmission.add_magnet(entry["magnet"], str(staging_dir))
        out_lower = (out or "").lower()

        if "duplicate" in out_lower:
            # Already in Transmission — find the existing entry and link it
            if entry.get("info_hash"):
                tid = await transmission.find_id_by_hash(entry["info_hash"])
                if tid is not None:
                    async with _lock:
                        if qid in _queue:
                            _queue[qid]["transmission_id"] = tid
                            _save_sync()
                    await _update(qid, "downloading", progress=0.0)
                    return
            await _update(qid, "failed", error="Duplicate torrent (already in Transmission — re-add manually)")
            return

        if out.strip() and "success" not in out_lower:
            err_msg = out.strip()[:200]
            logger.warning("Transmission rejected torrent %s: %s", qid, err_msg)
            await _update(qid, "failed", error=f"Transmission: {err_msg}")
            return

        # Find Transmission ID
        if entry.get("info_hash"):
            tid = await transmission.find_id_by_hash(entry["info_hash"])
            if tid is not None:
                async with _lock:
                    if qid in _queue:
                        _queue[qid]["transmission_id"] = tid
                        _save_sync()

        await _update(qid, "downloading", progress=0.0)
    except Exception as e:
        logger.exception("Failed to start download %s", qid)
        await _update(qid, "failed", error=str(e))


async def _update(qid: str, status: str, progress: Optional[float] = None,
                  error: Optional[str] = None, extra: Optional[dict] = None) -> None:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        entry["status"] = status
        if progress is not None:
            entry["progress"] = max(0.0, min(100.0, progress))
        if error is not None:
            entry["error"] = error
        if extra:
            entry.update(extra)
        entry["updated_at"] = int(time.time())
        _save_sync()


async def cancel(qid: str, delete_data: bool = True) -> bool:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return False
        tid = entry.get("transmission_id")
        entry["status"] = "cancelled"
        entry["updated_at"] = int(time.time())
        _save_sync()

    if tid is not None:
        try:
            await transmission.remove(tid, delete_data=delete_data)
        except Exception as e:
            logger.warning("Transmission remove %s failed: %s", tid, e)
    return True


async def delete(qid: str) -> bool:
    async with _lock:
        entry = _queue.pop(qid, None)
        if not entry:
            return False
        try:
            _order.remove(qid)
        except ValueError:
            pass
        if entry.get("info_hash"):
            _btih_index.pop(entry["info_hash"], None)
        _save_sync()

    # Remove from Transmission if active
    tid = entry.get("transmission_id")
    if tid is not None:
        try:
            await transmission.remove(tid, delete_data=True)
        except Exception:
            pass
    return True


async def poll_loop() -> None:
    """Background loop that polls Transmission for active download status."""
    while True:
        try:
            async with _lock:
                active = [(qid, entry.copy()) for qid, entry in _queue.items()
                          if entry.get("status") in ("downloading", "queued")]

            for qid, entry in active:
                try:
                    tid = entry.get("transmission_id")

                    # Try to find Transmission ID if missing
                    if tid is None and entry.get("info_hash"):
                        tid = await transmission.find_id_by_hash(entry["info_hash"])
                        if tid is not None:
                            async with _lock:
                                if qid in _queue:
                                    _queue[qid]["transmission_id"] = tid

                    if tid is None:
                        continue

                    info = await transmission.get_info(tid)
                    state = (info.get("state") or "").lower()
                    pct = info.get("percent")

                    new_status = entry["status"]
                    if state in ("seeding", "finished", "idle") and pct is not None and pct >= 100.0:
                        new_status = "ready"
                    elif state == "stopped":
                        new_status = "stopped"
                    elif state in ("downloading", "check waiting", "checking"):
                        new_status = "downloading"

                    await _update(qid, new_status, progress=pct, extra={
                        "rate_download_kib": info.get("rate_download_kib"),
                        "rate_upload_kib": info.get("rate_upload_kib"),
                        "eta": info.get("eta"),
                        "transmission_state": state,
                    })
                except Exception as e:
                    logger.debug("Poll error for %s: %s", qid, e)
        except Exception as e:
            logger.warning("poll_loop error: %s", e)

        await asyncio.sleep(_POLL_INTERVAL)
