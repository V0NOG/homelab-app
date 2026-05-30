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
            if entry.get("status") == "processing":
                entry["status"] = "downloading"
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


_EBOOK_EXTS = {".epub", ".pdf", ".mobi", ".azw", ".azw3"}


def _all_ebook_files(staging_dir: Path) -> list[Path]:
    """Return every regular file in staging_dir if and only if EVERY file
    is a known ebook extension. Otherwise returns an empty list — that
    signals the caller to fall back to manual review (safety guard so we
    never auto-move a video pack labelled as ebooks)."""
    files: list[Path] = []
    try:
        for p in staging_dir.rglob("*"):
            if not p.is_file():
                continue
            if p.suffix.lower() not in _EBOOK_EXTS:
                return []
            files.append(p)
    except Exception:
        return []
    return files


async def add(title: str, magnet: str, info_hash: str, category: str, requested_by: str = "",
              kindle_user_id: str = "", kindle_email: str = "") -> dict[str, Any]:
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
            # Per-user Kindle auto-send flag. Set to a Jellyfin user id when
            # the request came from the Books page PirateBay row with
            # "Send to Kindle" toggled. Poll loop consumes + clears it.
            "kindle_user_id": kindle_user_id or "",
            # Optional target selector for auto-send. Empty preserves legacy
            # first-linked-address behavior; "__all__" sends to all linked.
            "kindle_email": kindle_email or "",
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
            handled = await _handle_duplicate(qid, entry, staging_dir)
            if handled:
                return
            # Fall through: orphan was cleaned up, retry the add once
            out = await transmission.add_magnet(entry["magnet"], str(staging_dir))
            out_lower = (out or "").lower()
            if "duplicate" in out_lower:
                await _update(qid, "failed", error="Transmission still reports duplicate after cleanup")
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


def _staging_has_files(staging_dir: Path) -> bool:
    """True if staging_dir contains at least one regular file. Used as a
    sanity gate before we mark a torrent ready — Transmission can report
    100%/seeding for a torrent whose data lives elsewhere."""
    try:
        for p in staging_dir.rglob("*"):
            if p.is_file():
                return True
    except Exception:
        pass
    return False


def _managed_staging_dir(path: str) -> Optional[Path]:
    """Return path if it is inside the managed staging base, else None."""
    if not path:
        return None
    settings = get_settings()
    try:
        candidate = Path(path).resolve()
        base = settings.staging_base_dir.resolve()
    except Exception:
        return None
    if candidate == base or str(candidate).startswith(str(base) + "/"):
        return candidate
    return None


async def _handle_duplicate(qid: str, entry: dict, staging_dir: Path) -> bool:
    """Handle Transmission's 'duplicate torrent' response intelligently.

    Returns True if the caller is done (we attached/adopted), False if the
    caller should retry the add after we removed an orphan.
    """
    info_hash = entry.get("info_hash") or ""
    if not info_hash:
        await _update(qid, "failed", error="Duplicate torrent (no info_hash to disambiguate)")
        return True

    tid = await transmission.find_id_by_hash(info_hash)
    if tid is None:
        await _update(qid, "failed", error="Duplicate reported but no matching torrent found in Transmission")
        return True

    info = await transmission.get_info(tid)
    existing_dir = (info.get("download_dir") or "").rstrip("/")
    our_dir = str(staging_dir).rstrip("/")

    # Case 1: same staging dir — this IS our previous download, attach.
    if existing_dir == our_dir:
        async with _lock:
            if qid in _queue:
                _queue[qid]["transmission_id"] = tid
                _save_sync()
        pct = info.get("percent") or 0.0
        state = (info.get("state") or "").lower()
        if state in ("seeding", "finished", "idle") and pct >= 100.0 and _staging_has_files(staging_dir):
            await _update(qid, "ready", progress=pct)
        else:
            await _update(qid, "downloading", progress=pct)
        logger.info("Attached to existing Transmission torrent qid=%s tid=%s", qid, tid)
        return True

    # Case 2: different dir but data exists there — adopt the existing files
    # by repointing our staging_dir at them. Saves a re-download.
    settings = get_settings()
    base = str(settings.staging_base_dir.resolve()).rstrip("/")
    if existing_dir:
        try:
            resolved = str(Path(existing_dir).resolve()).rstrip("/")
        except Exception:
            resolved = existing_dir
        # Only adopt if the orphan lives under our staging base — refuse to
        # follow arbitrary paths outside our managed area.
        if resolved.startswith(base + "/") or resolved == base:
            orphan_path = Path(resolved)
            if orphan_path.exists() and _staging_has_files(orphan_path):
                async with _lock:
                    if qid in _queue:
                        _queue[qid]["transmission_id"] = tid
                        _queue[qid]["staging_dir"] = resolved
                        _save_sync()
                pct = info.get("percent") or 0.0
                state = (info.get("state") or "").lower()
                if state in ("seeding", "finished", "idle") and pct >= 100.0:
                    await _update(qid, "ready", progress=pct)
                else:
                    await _update(qid, "downloading", progress=pct)
                logger.info("Adopted orphan torrent qid=%s tid=%s dir=%s", qid, tid, resolved)
                return True

    # Case 3: orphan with no usable data — remove it so we can re-add cleanly.
    logger.info("Removing orphan Transmission torrent tid=%s existing_dir=%r", tid, existing_dir)
    try:
        await transmission.remove(tid, delete_data=False)
    except Exception as e:
        logger.warning("Failed to remove orphan tid=%s: %s", tid, e)
        await _update(qid, "failed", error="Could not clean up duplicate torrent in Transmission")
        return True
    return False  # caller should retry the add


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
                          if entry.get("status") in ("downloading", "queued", "stopped")]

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
                    extra = {
                        "rate_download_kib": info.get("rate_download_kib"),
                        "rate_upload_kib": info.get("rate_upload_kib"),
                        "eta": info.get("eta"),
                        "transmission_state": state,
                    }

                    if pct is not None and pct >= 100.0:
                        # Defence-in-depth: only flip to "ready" once the
                        # staging dir actually contains files. Stops the UI
                        # from offering Review on an empty/orphaned entry.
                        staging_dir = Path(entry.get("staging_dir") or "")
                        download_dir = _managed_staging_dir(info.get("download_dir") or "")
                        if not (staging_dir.exists() and _staging_has_files(staging_dir)):
                            if download_dir and download_dir.exists() and _staging_has_files(download_dir):
                                staging_dir = download_dir
                                extra["staging_dir"] = str(download_dir)

                        if staging_dir.exists() and _staging_has_files(staging_dir):
                            new_status = "ready"
                        else:
                            logger.warning(
                                "Skipping ready flip for %s — staging dir empty (dir=%s tx_dir=%s state=%s pct=%s)",
                                qid, staging_dir, info.get("download_dir"), state, pct,
                            )
                    elif state == "stopped":
                        new_status = "stopped"
                    elif state in ("downloading", "check waiting", "checking"):
                        new_status = "downloading"

                    await _update(qid, new_status, progress=pct, extra=extra)

                    # Auto-send-to-Kindle hook: if this transition just made
                    # the torrent ready AND it carries a per-user Kindle flag,
                    # try the safe auto-process path. Wrapped so any failure
                    # never breaks the poll loop.
                    if new_status == "ready" and entry.get("status") != "ready" and (entry.get("kindle_user_id") or ""):
                        try:
                            asyncio.create_task(_auto_kindle_dispatch(qid))
                        except Exception as e:
                            logger.warning("auto-kindle dispatch schedule failed qid=%s: %s", qid, e)
                except Exception as e:
                    logger.debug("Poll error for %s: %s", qid, e)
        except Exception as e:
            logger.warning("poll_loop error: %s", e)

        await asyncio.sleep(_POLL_INTERVAL)


async def _auto_kindle_dispatch(qid: str) -> None:
    """Background task: when a torrent flagged for Kindle auto-send becomes
    ready, move every ebook file from staging into final_books_dir and send
    each to the requesting user's Kindle. SAFE-MODE: bails out unless the
    staging dir contains only known ebook extensions — avoids auto-moving
    video packs that ended up in the ebooks category by mistake.
    Always clears kindle_user_id when done so we never re-fire."""
    entry = _queue.get(qid)
    if not entry:
        return
    jellyfin_id = (entry.get("kindle_user_id") or "").strip()
    if not jellyfin_id:
        return

    # Late imports keep this module free of cross-package side effects.
    from app.auth import kindle_store
    from app.services import kindle as kindle_service

    try:
        linked_emails = kindle_store.get_emails(jellyfin_id)
        if not linked_emails:
            logger.info("auto-kindle: user %s no longer has Kindle linked qid=%s", jellyfin_id, qid)
            return
        selected = (entry.get("kindle_email") or "").strip().lower()
        if selected == "__all__":
            kindle_emails = linked_emails
        elif selected and selected in linked_emails:
            kindle_emails = [selected]
        else:
            kindle_emails = [linked_emails[0]]
        if not kindle_service.is_configured():
            logger.warning("auto-kindle: SMTP not configured; leaving qid=%s for manual review", qid)
            return

        staging_dir = Path(entry.get("staging_dir") or "")
        ebooks = _all_ebook_files(staging_dir) if staging_dir.exists() else []
        if not ebooks:
            logger.info("auto-kindle: staging not ebook-only — leaving qid=%s for manual review", qid)
            return

        settings = get_settings()
        dest_dir = settings.final_books_dir
        dest_dir.mkdir(parents=True, exist_ok=True)

        moved_paths: list[Path] = []
        for src in ebooks:
            dest = dest_dir / src.name
            stem, suffix, i = dest.stem, dest.suffix, 2
            while dest.exists() and i <= 99:
                dest = dest_dir / f"{stem} ({i}){suffix}"
                i += 1
            try:
                shutil.move(str(src), str(dest))
                try:
                    dest.chmod(0o644)
                except Exception:
                    pass
                moved_paths.append(dest)
            except Exception as e:
                logger.warning("auto-kindle: move failed src=%s: %s", src, e)

        if not moved_paths:
            logger.warning("auto-kindle: nothing moved qid=%s", qid)
            return

        sent_ok, sent_fail = 0, 0
        for path in moved_paths:
            for kindle_email in kindle_emails:
                try:
                    await kindle_service.send_book(kindle_email, path, path.stem)
                    sent_ok += 1
                except Exception as e:
                    logger.warning("auto-kindle: send failed file=%s to=%s: %s", path.name, kindle_email, e)
                    sent_fail += 1

        logger.info(
            "auto-kindle qid=%s moved=%d sent_ok=%d sent_fail=%d -> %s",
            qid, len(moved_paths), sent_ok, sent_fail, ",".join(kindle_emails),
        )
    finally:
        # Always clear so we never re-fire even if part of the flow failed.
        async with _lock:
            cur = _queue.get(qid)
            if cur:
                cur["kindle_user_id"] = ""
                cur["kindle_email"] = ""
                _save_sync()
