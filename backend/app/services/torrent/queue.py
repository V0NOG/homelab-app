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
from app.services import events
from app.services.torrent import transmission

logger = logging.getLogger("torrent.queue")

QUEUE_MAX_ITEMS = 200
HISTORY_MAX_ITEMS = 100
TIMELINE_MAX_ITEMS = 24
_POLL_INTERVAL = 5  # seconds between status polls
_STARTUP_GRACE_SECONDS = 30
_TRANSFER_RECOVERY_COOLDOWN = 120
_READY_MISSING_GRACE_POLLS = 6
_READY_MISSING_LOG_INTERVAL = 300
_ENGINE_RETRY_COOLDOWN = 60
_AUTOMATION_RETRY_LIMIT = 3
_AUTOMATION_RETRY_COOLDOWN = 45
_AUTOMATION_NOTICE_TTL = 24 * 60 * 60

_FORBIDDEN_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_PAYLOAD_EXTS = {
    ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".ts", ".m2ts",
    ".mp3", ".flac", ".ogg", ".aac", ".m4a", ".m4b", ".aax", ".opus", ".wma", ".wav",
    ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".txt", ".html", ".htm",
    ".doc", ".docx", ".rtf", ".fb2", ".djvu", ".cbz", ".cbr",
}
_SUPPLEMENTAL_EXTS = {".srt", ".ass", ".ssa", ".sub", ".vtt"}
_IGNORED_EXTS = {
    ".torrent", ".nfo", ".sfv", ".md5", ".url", ".jpg", ".jpeg", ".png",
    ".part", ".tmp", ".crdownload",
}
_TERMINAL_STATUSES = {"moved", "completed", "done", "failed", "cancelled", "removed"}
_ACTIVE_STATUSES = {"queued", "downloading", "finalising", "stopped", "stalled", "paused", "staging_missing", "moving"}
_POLL_STATUSES = {"queued", "downloading", "finalising", "stopped", "stalled", "paused", "staging_missing"}
_READY_STATUSES = {"ready", "ready_for_review"}
_MOVED_STATUSES = {"moved", "completed", "done"}
_REVIVABLE_TERMINAL_STATUSES = {"failed", "cancelled", "removed"}

DOWNLOAD_PROFILES = [
    {
        "id": "movies",
        "label": "Movies",
        "category": "movies",
        "destination": "Movies",
        "auto_scan": "jellyfin",
        "auto_cleanup": True,
        "description": "Single film downloads that should appear in Jellyfin.",
    },
    {
        "id": "tv",
        "label": "TV",
        "category": "tv",
        "destination": "TV",
        "auto_scan": "jellyfin",
        "auto_cleanup": True,
        "description": "Episodes and season packs with review before moving.",
    },
    {
        "id": "anime",
        "label": "Anime",
        "category": "anime",
        "destination": "TV",
        "auto_scan": "jellyfin",
        "auto_cleanup": True,
        "description": "Anime torrents, usually reviewed into TV libraries.",
    },
    {
        "id": "audiobooks",
        "label": "Audiobooks",
        "category": "audiobooks",
        "destination": "Audiobooks",
        "auto_scan": "audiobookshelf",
        "auto_cleanup": True,
        "description": "Audiobook downloads with Audiobookshelf scan status.",
    },
    {
        "id": "books",
        "label": "Books",
        "category": "books",
        "destination": "Books",
        "auto_scan": "none",
        "auto_cleanup": True,
        "description": "eBooks and documents for ereader delivery.",
    },
    {
        "id": "music",
        "label": "Music",
        "category": "music",
        "destination": "Music",
        "auto_scan": "navidrome",
        "auto_cleanup": True,
        "description": "Music torrents moved into the music library.",
    },
]

DEFAULT_RECOVERY_SETTINGS = {
    "enabled": False,
    "interval_minutes": 10,
    "cooldown_minutes": 20,
    "reconnect_missing": True,
    "resume_stalled": True,
    "recheck_completed": True,
    "cleanup_moved": False,
    "notify_manual_action": True,
    "last_run_at": 0,
    "last_result": {},
}

# ── In-memory state ───────────────────────────────────────────────────────────
_queue: dict[str, dict[str, Any]] = {}
_order: list[str] = []
_history: dict[str, dict[str, Any]] = {}
_history_order: list[str] = []
_btih_index: dict[str, str] = {}   # info_hash -> queue id
_lock = asyncio.Lock()
_import_ready = asyncio.Event()


async def wait_for_import_ready(timeout: float) -> None:
    try:
        await asyncio.wait_for(_import_ready.wait(), timeout)
    except asyncio.TimeoutError:
        pass
    finally:
        _import_ready.clear()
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
        tmp.write_text(json.dumps({
            "queue": _queue,
            "order": _order,
            "history": _history,
            "history_order": _history_order,
        }, default=str))
        tmp.replace(f)
    except Exception as e:
        logger.warning("Queue save failed: %s", e)


def _now() -> int:
    return int(time.time())


def _lifecycle_for_status(status: str) -> str:
    if status in _READY_STATUSES:
        return "ready_for_review"
    if status in _MOVED_STATUSES:
        return "moved"
    if status in ("queued", "downloading", "finalising", "stopped", "stalled", "paused", "staging_missing", "moving"):
        return status
    return status or "queued"


def _requester_list(entry: dict[str, Any]) -> list[str]:
    raw = entry.get("requested_by_users")
    users: list[str] = []
    if isinstance(raw, list):
        users.extend(str(x).strip() for x in raw if str(x).strip())
    legacy = str(entry.get("requested_by") or "").strip()
    if legacy:
        users.append(legacy)
    seen: set[str] = set()
    result: list[str] = []
    for user in users:
        key = user.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(user)
    return result


def _display_state(entry: dict[str, Any]) -> dict[str, str]:
    status = str(entry.get("status") or "").lower()
    lifecycle = _lifecycle_for_status(status)
    progress = float(entry.get("progress") or 0)
    if status in {"failed", "cancelled", "removed"}:
        label = {"cancelled": "Cancelled", "removed": "Removed"}.get(status, "Failed")
        return {"ui_state": "failed", "queue_group": "failed", "ui_state_label": label}
    if lifecycle == "moved" or status in _MOVED_STATUSES:
        return {"ui_state": "done", "queue_group": "moved", "ui_state_label": "Done"}
    if lifecycle == "ready_for_review" or status in _READY_STATUSES:
        return {"ui_state": "review", "queue_group": "ready", "ui_state_label": "Ready"}
    if status == "staging_missing":
        return {"ui_state": "review", "queue_group": "ready", "ui_state_label": "Needs Recheck"}
    if status == "paused" and entry.get("user_paused") and progress < 100:
        return {"ui_state": "paused", "queue_group": "active", "ui_state_label": "Paused"}
    if status in {"stopped", "stalled", "paused"}:
        label = "Complete" if progress >= 100 else "Restarting"
        group = "ready" if progress >= 100 else "active"
        state = "review" if progress >= 100 else "active"
        return {"ui_state": state, "queue_group": group, "ui_state_label": label}
    if status in {"queued", "downloading", "processing", "finalising", "moving"}:
        label = {
            "queued": "Queued",
            "downloading": "Downloading",
            "processing": "Processing",
            "finalising": "Checking",
            "moving": "Moving",
        }.get(status, "Active")
        return {"ui_state": "active", "queue_group": "active", "ui_state_label": label}
    return {"ui_state": status or "queued", "queue_group": "active", "ui_state_label": (status or "queued").replace("_", " ").title()}


def _primary_action(entry: dict[str, Any]) -> str:
    state = _display_state(entry)["ui_state"]
    status = str(entry.get("status") or "").lower()
    progress = float(entry.get("progress") or 0)
    if state == "review":
        if status in {"staging_missing", "finalising"} or progress >= 100:
            return "review" if status in _READY_STATUSES else "recheck"
        return "review"
    if state == "paused":
        return "resume"
    if state == "failed":
        if entry.get("source_unavailable"):
            return "cancel"
        return "retry"
    if status == "moving":
        return "wait"
    if state == "active":
        return "cancel"
    if state == "done":
        return "open"
    return ""


def _path_exists(value: Any) -> bool:
    try:
        return bool(value) and Path(str(value)).exists()
    except Exception:
        return False


def _suggested_action_label(action: str) -> str:
    return {
        "review": "Open Review",
        "recheck": "Recheck",
        "resume": "Resume",
        "retry": "Retry",
        "cancel": "Cancel",
        "open": "Open",
        "scan_library": "Scan Library",
        "cleanup_transmission": "Clean Up",
        "wait": "Wait",
    }.get(action or "", "Open")


def _format_bytes(value: Any) -> str:
    try:
        size = float(value)
    except Exception:
        return ""
    units = ["B", "KB", "MB", "GB", "TB"]
    idx = 0
    while size >= 1024 and idx < len(units) - 1:
        size /= 1024.0
        idx += 1
    if idx == 0:
        return f"{int(size)} {units[idx]}"
    return f"{size:.1f} {units[idx]}".replace(".0 ", " ")


def _transfer_detail(item: dict[str, Any], progress: float) -> str:
    parts: list[str] = []
    if progress > 0:
        parts.append(f"{round(progress)}%")
    rate = item.get("rate_download_kib")
    try:
        rate_bytes = float(rate) * 1024.0 if rate is not None else 0
    except Exception:
        rate_bytes = 0
    if rate_bytes > 0:
        parts.append(f"{_format_bytes(rate_bytes)}/s")
    eta = str(item.get("eta") or "").strip()
    if eta:
        parts.append(f"{eta} remaining")
    remaining = _format_bytes(item.get("remaining_bytes")) if item.get("remaining_bytes") else ""
    total = _format_bytes(item.get("size_bytes")) if item.get("size_bytes") else ""
    if remaining and total:
        parts.append(f"{remaining} of {total} left")
    elif total:
        parts.append(total)
    return " · ".join(parts)


def _doctor_action_description(action: str) -> str:
    return {
        "review": "Open the review step so you can choose what gets moved into the library.",
        "recheck": "Ask Atrium to inspect Transmission and the staging folder again.",
        "resume": "Start the existing Transmission torrent again without creating a duplicate.",
        "retry": "Re-add the torrent to Transmission and reset the failed queue record.",
        "cancel": "Stop the active download and remove its staging data.",
        "cleanup_transmission": "Remove the old Transmission record without deleting library files.",
        "open": "Open or inspect the completed library item.",
        "wait": "No corrective action is needed yet; let the current operation continue.",
    }.get(action or "", "Open the item details.")


def download_profiles() -> list[dict[str, Any]]:
    return [dict(profile) for profile in DOWNLOAD_PROFILES]


def download_profile(profile_id: str = "", category: str = "") -> dict[str, Any]:
    wanted = (profile_id or category or "").strip().lower()
    aliases = {"movie": "movies", "show": "tv", "television": "tv", "ebook": "books", "ebooks": "books", "audio": "audiobooks"}
    wanted = aliases.get(wanted, wanted)
    for profile in DOWNLOAD_PROFILES:
        if wanted in {profile["id"], profile["category"]}:
            return dict(profile)
    return {
        "id": "other",
        "label": "Other",
        "category": category or "other",
        "destination": "Review",
        "auto_scan": "none",
        "auto_cleanup": False,
        "description": "Manual review destination.",
    }


def _timeline_event(event: str, label: str, ts: Any, detail: str = "", tone: str = "info") -> dict[str, Any] | None:
    try:
        when = int(float(ts or 0))
    except Exception:
        when = 0
    if not when:
        return None
    return {"event": event, "label": label, "ts": when, "detail": detail, "tone": tone}


def _append_timeline_event(entry: dict[str, Any], event: str, label: str, detail: str = "", tone: str = "info") -> None:
    now = _now()
    events_list = entry.setdefault("timeline_events", [])
    if not isinstance(events_list, list):
        events_list = []
        entry["timeline_events"] = events_list
    last = events_list[-1] if events_list else {}
    if last.get("event") == event and int(last.get("ts") or 0) == now:
        return
    events_list.append({"event": event, "label": label, "ts": now, "detail": detail, "tone": tone})
    del events_list[:-TIMELINE_MAX_ITEMS]


def _timeline_for_item(item: dict[str, Any]) -> list[dict[str, Any]]:
    events_list: list[dict[str, Any]] = []
    for event in item.get("timeline_events") or []:
        if isinstance(event, dict) and event.get("label") and event.get("ts"):
            events_list.append({
                "event": str(event.get("event") or "event"),
                "label": str(event.get("label") or "Updated"),
                "ts": int(float(event.get("ts") or 0)),
                "detail": str(event.get("detail") or ""),
                "tone": str(event.get("tone") or "info"),
            })
    inferred = [
        _timeline_event("queued", "Queued", item.get("created_at"), "Download was added to Atrium.", "info"),
        _timeline_event("started", "Started", item.get("started_at"), "Transmission accepted the torrent.", "info"),
        _timeline_event("completed", "Downloaded", item.get("completed_at"), "Payload files are ready for review.", "ok"),
        _timeline_event("reviewed", "Reviewed", item.get("reviewed_at"), "Move destination was approved.", "info"),
        _timeline_event("moved", "Moved", item.get("moved_at"), item.get("final_destination_path") or "Moved into the library.", "ok"),
        _timeline_event("scan", "Library scan", item.get("audiobookshelf_scanned_at") or item.get("library_scan_requested_at"), "Library scan was requested.", "ok"),
        _timeline_event("failed", "Failed", item.get("failed_at"), item.get("error") or item.get("diagnostic") or "Needs attention.", "bad"),
        _timeline_event("archived", "Archived", item.get("archived_at"), "Hidden from the main Download Center.", "info"),
        _timeline_event("updated", "Updated", item.get("updated_at"), item.get("status_message") or "", "info"),
    ]
    events_list.extend(event for event in inferred if event)
    seen: set[tuple[str, int]] = set()
    out: list[dict[str, Any]] = []
    for event in sorted(events_list, key=lambda row: int(row.get("ts") or 0)):
        key = (str(event.get("event") or event.get("label")), int(event.get("ts") or 0))
        if key in seen:
            continue
        seen.add(key)
        out.append(event)
    return out[-TIMELINE_MAX_ITEMS:]


def _library_scan_status(item: dict[str, Any]) -> dict[str, Any]:
    profile = download_profile(category=str(item.get("category") or ""))
    provider = profile.get("auto_scan") or "none"
    status = str(item.get("status") or "").lower()
    final_path = str(item.get("final_destination_path") or "")
    if provider == "none":
        return {"provider": "none", "label": "Manual", "state": "not_needed", "detail": "No automatic media scan is configured for this profile."}
    label = {"jellyfin": "Jellyfin", "navidrome": "Navidrome", "audiobookshelf": "Audiobookshelf"}.get(provider, "Library")
    if status not in _MOVED_STATUSES:
        return {"provider": provider, "label": label, "state": "waiting", "detail": "Library scan will matter after the item is moved."}
    if provider == "audiobookshelf":
        scan = item.get("audiobookshelf_scan") or {}
        if scan.get("ok"):
            return {"provider": provider, "label": label, "state": "requested", "detail": "Audiobookshelf scan was requested.", "at": scan.get("at")}
        if scan.get("error"):
            return {"provider": provider, "label": label, "state": "failed", "detail": scan.get("error"), "at": scan.get("at")}
        return {"provider": provider, "label": label, "state": "pending", "detail": "Moved, but no Audiobookshelf scan result is recorded yet."}
    if final_path and _path_exists(final_path):
        return {"provider": provider, "label": label, "state": "visible_on_disk", "detail": "Files are in the library path. The media server may still be scanning."}
    return {"provider": provider, "label": label, "state": "check", "detail": "Moved record exists, but the final path is not currently visible."}


def _path_check(label: str, value: Any, *, max_files: int = 80) -> dict[str, Any]:
    path_text = str(value or "").strip()
    if not path_text:
        return {"label": label, "status": "warn", "value": "Not set", "detail": ""}
    path = Path(path_text)
    try:
        if not path.exists():
            return {"label": label, "status": "bad", "value": "Missing", "detail": path_text}
        if path.is_file():
            return {"label": label, "status": "ok", "value": _format_bytes(path.stat().st_size), "detail": path_text}
        count = 0
        size = 0
        capped = False
        for child in path.rglob("*"):
            if not child.is_file():
                continue
            count += 1
            if count <= max_files:
                try:
                    size += child.stat().st_size
                except Exception:
                    pass
            if count >= max_files:
                capped = True
                break
        label_value = f"{count}{'+' if capped else ''} file{'s' if count != 1 else ''}"
        if size:
            label_value += f" · {_format_bytes(size)}"
        return {"label": label, "status": "ok", "value": label_value, "detail": path_text}
    except Exception as e:
        return {"label": label, "status": "warn", "value": "Could not inspect", "detail": f"{path_text} · {e}"}


def _doctor_recommendation(item: dict[str, Any], tx_found: bool, staging_ok: bool, final_ok: bool) -> dict[str, str]:
    status = str(item.get("status") or "").lower()
    action = str(item.get("suggested_action") or item.get("primary_action") or "").lower()
    if status in _MOVED_STATUSES:
        if item.get("transmission_cleanup_available"):
            action = "cleanup_transmission"
            reason = "The library files are moved, but Transmission still has a record pointing at the old download."
        else:
            action = "open"
            reason = "The item is already moved to the library."
    elif status in _READY_STATUSES:
        action = "review"
        reason = "Atrium found payload files and needs you to approve where they should move."
    elif status in {"staging_missing", "finalising"}:
        action = "recheck"
        reason = "Transmission says the download is complete, but Atrium needs to verify the staging files."
    elif is_user_paused(item):
        action = "resume"
        reason = "You paused this download. Atrium leaves it alone until you resume it."
    elif status in {"stopped", "stalled", "paused"}:
        action = "wait"
        reason = "Atrium automatically restarts requested downloads and periodically asks trackers for peers."
    elif status in {"failed", "cancelled"}:
        action = "retry"
        reason = "This queue item is not active; retry will create a fresh Transmission job."
    elif status in {"queued", "downloading", "moving"}:
        action = "wait"
        reason = "The item is currently being handled. No corrective action is needed yet."
    elif not tx_found and status in _POLL_STATUSES:
        action = "recheck"
        reason = "Atrium has a queue record but cannot see the matching Transmission torrent."
    elif final_ok:
        action = "open"
        reason = "The final library path is visible."
    elif not staging_ok and status not in _MOVED_STATUSES:
        action = "recheck"
        reason = "The staging path is not visible from Atrium."
    else:
        reason = item.get("health_detail") or "Atrium has enough information to show the current queue state."
    return {
        "action": action or "open",
        "label": _suggested_action_label(action),
        "reason": reason,
        "description": _doctor_action_description(action),
    }


def _health_diagnostic(item: dict[str, Any]) -> dict[str, Any]:
    status = str(item.get("status") or "").lower()
    display = _display_state(item)
    progress = float(item.get("progress") or 0)
    primary = _primary_action(item)
    requested_by = _requester_list(item)
    shared = len(requested_by) > 1
    owners = ", ".join(requested_by[:3])
    if len(requested_by) > 3:
        owners += f" +{len(requested_by) - 3}"

    visibility = "Shared download" if shared else ("Personal download" if owners else "Download")
    if display["queue_group"] == "moved":
        visibility = "Available in library" if shared else "Moved to library"
    elif shared:
        visibility = f"Shared by {owners}" if owners else "Shared download"

    reason = display["ui_state_label"]
    detail = str(item.get("diagnostic") or item.get("status_message") or item.get("error") or "").strip()
    level = "info"
    action = primary or "open"

    final_path = item.get("final_destination_path") or ""
    staging_path = item.get("canonical_staging_dir") or item.get("staging_dir") or ""
    download_dir = item.get("download_dir") or ""
    payload_files = item.get("payload_files") or []
    transmission_id = item.get("transmission_id")

    if display["queue_group"] == "moved":
        level = "ok"
        action = "scan_library" if item.get("category") == "audiobooks" or "Audiobooks" in str(final_path) else "open"
        reason = "Moved to library"
        if final_path and _path_exists(final_path):
            detail = "The final library path exists. Library scans may still be catching up."
        elif final_path:
            level = "warn"
            reason = "Moved record needs checking"
            detail = "Atrium marked this moved, but the final path is not currently visible."
        else:
            detail = detail or "Atrium marked this download as moved."
        if transmission_id is not None and not item.get("transmission_cleaned_at"):
            action = "cleanup_transmission"
            detail = f"{detail} Transmission still has the old torrent record; clean it up when you no longer need to seed."
    elif status in {"ready", "ready_for_review"} or display["ui_state"] == "review":
        level = "warn"
        action = "review"
        reason = "Waiting for review"
        if item.get("move_interrupted"):
            reason = "Move interrupted"
        elif payload_files:
            detail = f"Atrium found {len(payload_files)} payload file{'s' if len(payload_files) != 1 else ''}. Approve the move destination to finish it."
        else:
            detail = detail or "The download looks complete, but payload files need review before moving."
        if status in {"staging_missing", "finalising"} or (progress >= 100 and not payload_files):
            level = "bad" if status == "staging_missing" else "warn"
            action = "recheck"
            reason = "Completed but files are missing"
            detail = detail or "Transmission reached 100%, but Atrium cannot see the staging files yet."
    elif status == "staging_missing":
        level = "bad"
        action = "recheck"
        reason = "Completed but files are missing"
        detail = detail or "Transmission finished, but the staging path is not mounted or the payload moved unexpectedly."
    elif is_user_paused(item) and progress < 100:
        level = "info"
        action = "resume"
        reason = "Paused"
        detail = "You paused this download. Resume it to carry on from where it stopped."
    elif status in {"stopped", "stalled", "paused"}:
        level = "warn"
        action = "cancel" if progress < 100 else "recheck"
        reason = "Restarting automatically" if progress < 100 else "Completed; checking files"
        detail = detail or "Atrium will keep the torrent started and periodically reannounce it while waiting for peers."
    elif status == "failed":
        level = "bad"
        action = "cancel" if item.get("source_unavailable") else "retry"
        reason = "No reachable torrent source" if item.get("source_unavailable") else "Failed"
        detail = detail or "Transmission or the import step reported a failure."
    elif status == "moving":
        action = "wait"
        reason = "Moving to library"
    elif status == "finalising":
        level = "info"
        action = "wait"
        reason = "Checking completed download"
        detail = detail or "Transmission says the download finished. Atrium is waiting for payload files to appear."
    elif display["ui_state"] == "active":
        level = "info"
        action = "cancel"
        reason = "Downloading"
        detail = detail or _transfer_detail(item, progress) or "Transmission is still working on this download."

    if transmission_id is None and display["queue_group"] == "active" and not is_user_paused(item):
        level = "warn"
        action = "recheck"
        reason = "Transmission link missing"
        detail = "Atrium has a queue record but no Transmission ID. Recheck to reconnect by info hash or clean it up."

    facts = [
        {"label": "Status", "value": status or item.get("lifecycle_status") or "queued"},
        {"label": "State", "value": display["ui_state_label"]},
        {"label": "Suggested fix", "value": _suggested_action_label(action)},
        {"label": "Visibility", "value": visibility},
    ]
    if owners:
        facts.append({"label": "Requested by", "value": owners})
    if transmission_id is not None:
        facts.append({"label": "Transmission ID", "value": str(transmission_id)})
    if item.get("transmission_cleaned_at"):
        facts.append({"label": "Transmission cleanup", "value": "Done"})
    if item.get("info_hash") or item.get("transmission_hash"):
        facts.append({"label": "Info hash", "value": str(item.get("info_hash") or item.get("transmission_hash"))})
    if staging_path:
        facts.append({"label": "Staging path", "value": str(staging_path)})
    if final_path:
        facts.append({"label": "Final path", "value": str(final_path)})
    elif download_dir:
        facts.append({"label": "Download path", "value": str(download_dir)})

    return {
        "health_level": level,
        "health_reason": reason,
        "health_detail": detail,
        "visibility_label": visibility,
        "suggested_action": action,
        "suggested_action_label": _suggested_action_label(action),
        "diagnostic_facts": facts,
    }


def _migrate_entry(entry: dict[str, Any]) -> None:
    if entry.get("status") == "processing":
        entry["status"] = "downloading"
    if entry.get("status") == "ready_for_review":
        entry["status"] = "ready"
    if entry.get("status") == "completed":
        entry.setdefault("moved_at", entry.get("updated_at"))
    if entry.get("status") in _MOVED_STATUSES and (entry.get("status_message") or "").lower() == "ready for review":
        entry["status_message"] = "Moved"
    if entry.get("status") == "failed" and (entry.get("status_message") or "") == "Torrent missing from Transmission":
        entry["progress"] = 0.0
        entry["transmission_id"] = None
        entry["eta"] = None
        entry["eta_seconds"] = None
        entry["rate_download_kib"] = None
        entry["rate_upload_kib"] = None
        entry["remaining_bytes"] = None
    entry.setdefault("created_at", _now())
    entry.setdefault("updated_at", entry.get("created_at") or _now())
    entry.setdefault("original_title", entry.get("title") or entry.get("name") or "")
    entry.setdefault("display_title", entry.get("title") or entry.get("original_title") or "")
    entry.setdefault("transmission_name", entry.get("transmission_name") or "")
    entry.setdefault("transmission_hash", entry.get("transmission_hash") or entry.get("info_hash") or "")
    entry.setdefault("download_dir", entry.get("download_dir") or "")
    entry.setdefault("canonical_staging_dir", entry.get("canonical_staging_dir") or entry.get("staging_dir") or "")
    entry.setdefault("payload_files", entry.get("payload_files") or [])
    entry.setdefault("status_message", entry.get("status_message") or "")
    entry.setdefault("diagnostic", entry.get("diagnostic") or "")
    entry.setdefault("automation_attempts", 0)
    entry.setdefault("automation_recovery_enabled", False)
    entry.setdefault("automation_state", "")
    entry.setdefault("automation_message", "")
    entry.setdefault("automation_next_retry_at", 0)
    entry.setdefault("requested_season", 0)
    entry.setdefault("requested_episode", 0)
    if entry.get("status") == "staging_missing":
        entry["automation_recovery_enabled"] = True
    category = str(entry.get("category") or "").strip().lower()
    is_book_download = category in {"book", "books", "ebook", "ebooks"}
    is_audiobook_download = category in {"audiobook", "audiobooks"}
    legacy_book_download = is_book_download and "book_auto_import" not in entry
    if is_book_download or is_audiobook_download:
        if not entry.get("workflow_owner"):
            entry["workflow_owner"] = "books"
    else:
        entry.setdefault("workflow_owner", "")
    if is_book_download:
        if entry.get("status") not in _TERMINAL_STATUSES | {"moving"}:
            entry["book_auto_import"] = False
    entry.setdefault(
        "book_auto_import",
        legacy_book_download and entry.get("status") not in _TERMINAL_STATUSES | {"moving"},
    )
    requesters = _requester_list(entry)
    if requesters:
        entry["requested_by"] = requesters[0]
        entry["requested_by_users"] = requesters
    entry["lifecycle_status"] = _lifecycle_for_status(entry.get("status") or "")


def _remember_history_sync(entry: dict[str, Any], *, archived: bool = False) -> None:
    qid = entry.get("id")
    if not qid:
        return
    status = entry.get("status") or ""
    if status not in _TERMINAL_STATUSES:
        return
    now = _now()
    record = dict(entry)
    record["history_entry"] = True
    record["history_recorded_at"] = record.get("history_recorded_at") or record.get("moved_at") or record.get("completed_at") or record.get("failed_at") or record.get("updated_at") or now
    if archived:
        record["archived_at"] = now
    elif qid in _history and _history[qid].get("archived_at"):
        record["archived_at"] = _history[qid].get("archived_at")
    _history[qid] = record
    if qid in _history_order:
        _history_order.remove(qid)
    _history_order.insert(0, qid)
    while len(_history_order) > HISTORY_MAX_ITEMS:
        old = _history_order.pop()
        _history.pop(old, None)


def load() -> None:
    global _queue, _order, _history, _history_order, _btih_index
    try:
        f = _persist_file()
        if not f.exists():
            return
        data = json.loads(f.read_text())
        _queue = data.get("queue", {})
        _order = data.get("order", [])
        _history = data.get("history", {})
        _history_order = data.get("history_order", [])
        _btih_index = {}
        # Reconcile legacy duplicate rows before exposing the queue. A retry or
        # orphan recovery could previously create two IDs for the same info
        # hash, both pointing at one Transmission job and staging directory.
        # Keep the original request and merge its requester/delivery metadata;
        # removing the duplicate row does not touch Transmission or payloads.
        by_hash: dict[str, str] = {}
        for qid in list(_order):
            entry = _queue.get(qid)
            if not isinstance(entry, dict) or entry.get("status") in _TERMINAL_STATUSES:
                continue
            info_hash = str(entry.get("info_hash") or entry.get("transmission_hash") or "").strip().lower()
            if not info_hash:
                continue
            canonical_id = by_hash.get(info_hash)
            if not canonical_id or canonical_id not in _queue:
                by_hash[info_hash] = qid
                continue
            canonical = _queue[canonical_id]
            # Prefer the oldest request; it owns the canonical staging folder.
            if int(entry.get("created_at") or 0) < int(canonical.get("created_at") or 0):
                canonical_id, qid = qid, canonical_id
                canonical, entry = entry, canonical
                by_hash[info_hash] = canonical_id
            users = _requester_list(canonical) + _requester_list(entry)
            canonical["requested_by_users"] = list(dict.fromkeys(users))
            if canonical["requested_by_users"]:
                canonical["requested_by"] = canonical["requested_by_users"][0]
            for key in ("kindle_user_id", "kindle_email", "kobo_device_ids", "media_title", "media_author", "media_year", "media_cover_url"):
                if not canonical.get(key) and entry.get(key):
                    canonical[key] = entry[key]
            canonical["kindle_requested"] = bool(canonical.get("kindle_requested") or entry.get("kindle_requested"))
            canonical["updated_at"] = max(int(canonical.get("updated_at") or 0), int(entry.get("updated_at") or 0))
            _queue.pop(qid, None)
            if qid in _order:
                _order.remove(qid)
            logger.warning("Merged duplicate queue row %s into %s for info hash %s", qid, canonical_id, info_hash[:12])
        for entry in _queue.values():
            _migrate_entry(entry)
            if entry.get("status") in _TERMINAL_STATUSES:
                _remember_history_sync(entry)
        for entry in _history.values():
            _migrate_entry(entry)
            entry["history_entry"] = True
        for qid in list(_history):
            if qid not in _history_order:
                _history_order.append(qid)
        for entry in _queue.values():
            btih = entry.get("info_hash")
            if btih:
                _btih_index[btih] = entry["id"]
        _save_sync()
        logger.info("Loaded %d queue entries and %d history entries from disk", len(_queue), len(_history))
    except Exception as e:
        logger.warning("Queue load failed: %s", e)


def _serialize(entry: dict[str, Any]) -> dict[str, Any]:
    item = dict(entry)
    item["lifecycle_status"] = _lifecycle_for_status(item.get("status") or "")
    item.update(_display_state(item))
    item["primary_action"] = _primary_action(item)
    item["requested_by_users"] = _requester_list(item)
    if item["requested_by_users"]:
        item["requested_by"] = item["requested_by_users"][0]
    item["shared_request"] = len(item["requested_by_users"]) > 1
    item["ownership_label"] = ", ".join(item["requested_by_users"][:3])
    if len(item["requested_by_users"]) > 3:
        item["ownership_label"] += f" +{len(item['requested_by_users']) - 3}"
    item.setdefault("display_title", item.get("title") or item.get("original_title") or item.get("transmission_name") or "")
    item.setdefault("canonical_staging_dir", item.get("staging_dir") or "")
    item.setdefault("final_destination_path", item.get("final_destination_path") or "")
    item.setdefault("status_message", item.get("status_message") or "")
    item.setdefault("diagnostic", item.get("diagnostic") or item.get("error") or "")
    item["history_entry"] = bool(item.get("history_entry"))
    item["archived"] = bool(item.get("archived_at"))
    profile = download_profile(category=str(item.get("category") or ""))
    item["download_profile"] = profile
    item["download_profile_id"] = profile.get("id")
    item["download_profile_label"] = profile.get("label")
    item["timeline"] = _timeline_for_item(item)
    item["library_scan_status"] = _library_scan_status(item)
    item["transmission_cleanup_available"] = (
        item.get("status") in _MOVED_STATUSES
        and item.get("transmission_id") is not None
        and not item.get("transmission_cleaned_at")
    )
    item.update(_health_diagnostic(item))
    return item


def _matches_state_filter(entry: dict[str, Any], state: str) -> bool:
    archived = bool(entry.get("archived_at"))
    if state == "archived":
        return archived
    if archived:
        return False
    status = entry.get("status") or ""
    lifecycle = _lifecycle_for_status(status)
    display = _display_state(entry)
    if state in ("", "all"):
        return True
    if state == "history":
        return bool(entry.get("history_entry")) or status in _TERMINAL_STATUSES
    if state == "active":
        return display["queue_group"] == "active"
    if state == "ready":
        return display["queue_group"] == "ready"
    if state in ("done", "moved", "completed"):
        return display["queue_group"] == "moved"
    if state == "failed":
        return display["queue_group"] == "failed"
    return status == state or lifecycle == state


def all_items(state: str = "all") -> list[dict[str, Any]]:
    rows = [_serialize(_queue[qid]) for qid in _order if qid in _queue and _matches_state_filter(_queue[qid], state)]
    active_ids = set(_queue)
    if state in {"", "all", "done", "moved", "completed", "failed", "history", "archived"}:
        rows.extend(
            _serialize(_history[qid])
            for qid in _history_order
            if qid in _history and qid not in active_ids and _matches_state_filter(_history[qid], state)
        )
    return rows


def get_item(qid: str, *, include_history: bool = False) -> Optional[dict[str, Any]]:
    return _queue.get(qid) or (_history.get(qid) if include_history else None)


def get_public_item(qid: str) -> Optional[dict[str, Any]]:
    """The queue row in the same shape GET /queue returns."""
    entry = _queue.get(qid)
    return _serialize(entry) if entry else None


def archive_summary() -> dict[str, Any]:
    archived = all_items("archived")
    by_category: dict[str, int] = {}
    latest = 0
    for item in archived:
        category = str(item.get("category") or "other")
        by_category[category] = by_category.get(category, 0) + 1
        try:
            latest = max(latest, int(item.get("archived_at") or item.get("updated_at") or 0))
        except Exception:
            pass
    return {
        "count": len(archived),
        "by_category": by_category,
        "latest_archived_at": latest or None,
        "items": archived,
    }


async def archive_terminal_history() -> dict[str, Any]:
    """Archive terminal torrent items that are already in history/completed groups.
    Active downloads, failed items, and ready-for-review items are intentionally
    left visible because they still need user action.
    """
    archived_ids: list[str] = []
    skipped = 0
    now = _now()
    async with _lock:
        for qid in list(_order):
            entry = _queue.get(qid)
            if not entry:
                continue
            if entry.get("archived_at"):
                skipped += 1
                continue
            if _display_state(entry).get("queue_group") != "moved":
                skipped += 1
                continue
            entry["archived_at"] = now
            entry["updated_at"] = now
            _append_timeline_event(entry, "archived", "Archived", "Hidden from the main Download Center.", "info")
            _remember_history_sync(entry, archived=True)
            archived_ids.append(qid)
        for qid in list(_history_order):
            entry = _history.get(qid)
            if not entry:
                continue
            if entry.get("archived_at"):
                skipped += 1
                continue
            if _display_state(entry).get("queue_group") != "moved":
                skipped += 1
                continue
            entry["archived_at"] = now
            entry["updated_at"] = now
            _append_timeline_event(entry, "archived", "Archived", "Hidden from the main Download Center.", "info")
            archived_ids.append(qid)
        _save_sync()
    if archived_ids:
        events.publish("queue.changed", {"source": "torrent", "status": "archived", "reason": "bulk_archive", "count": len(archived_ids)})
    return {"success": True, "archived": len(archived_ids), "skipped": skipped, "ids": archived_ids}


def queue_health_snapshot() -> dict[str, Any]:
    active = all_items("active")
    ready = all_items("ready")
    failed = all_items("failed")
    archived = all_items("archived")
    stalled = [item for item in active if str(item.get("status") or "").lower() in {"stalled", "stopped", "paused"} and not item.get("user_paused")]
    missing = [item for item in ready + failed if str(item.get("status") or "").lower() == "staging_missing"]
    cleanup = [item for item in all_items("moved") if item.get("transmission_cleanup_available")]
    issue_count = len(failed) + len(stalled) + len(missing)
    tone = "bad" if failed or missing else ("warn" if stalled or ready or cleanup else "ok")
    download_rate_kib = 0.0
    upload_rate_kib = 0.0
    for item in active:
        try:
            download_rate_kib += float(item.get("rate_download_kib") or 0)
        except Exception:
            pass
        try:
            upload_rate_kib += float(item.get("rate_upload_kib") or 0)
        except Exception:
            pass
    return {
        "tone": tone,
        "summary": "Needs attention" if tone == "bad" else ("Review pending" if tone == "warn" else "Queue healthy"),
        "download_rate_kib": round(download_rate_kib, 1),
        "upload_rate_kib": round(upload_rate_kib, 1),
        "speed": f"{_format_bytes(download_rate_kib * 1024)}/s" if download_rate_kib > 0 else "0 B/s",
        "counts": {
            "active": len(active),
            "ready": len(ready),
            "failed": len(failed),
            "stalled": len(stalled),
            "missing": len(missing),
            "cleanup": len(cleanup),
            "archived": len(archived),
        },
        "actions": [
            {"id": "failed", "label": "Fix failed downloads", "count": len(failed), "status": "failed"},
            {"id": "review", "label": "Review completed downloads", "count": len(ready), "status": "review"},
            {"id": "cleanup", "label": "Clean moved Transmission records", "count": len(cleanup), "status": "done"},
            {"id": "archived", "label": "Open archive", "count": len(archived), "status": "archived"},
        ],
    }


def _settings_dir() -> Path:
    path = get_settings().app_user_data_dir / "settings"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _recovery_settings_path() -> Path:
    return _settings_dir() / "queue_recovery.json"


def recovery_settings() -> dict[str, Any]:
    data = dict(DEFAULT_RECOVERY_SETTINGS)
    try:
        fp = _recovery_settings_path()
        if fp.exists():
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                data.update(raw)
    except Exception:
        pass
    data["interval_minutes"] = max(2, min(180, int(data.get("interval_minutes") or DEFAULT_RECOVERY_SETTINGS["interval_minutes"])))
    data["cooldown_minutes"] = max(0, min(1440, int(data.get("cooldown_minutes") or DEFAULT_RECOVERY_SETTINGS["cooldown_minutes"])))
    for key in ("enabled", "reconnect_missing", "resume_stalled", "recheck_completed", "cleanup_moved", "notify_manual_action"):
        data[key] = bool(data.get(key))
    return data


def save_recovery_settings(patch: dict[str, Any]) -> dict[str, Any]:
    data = recovery_settings()
    for key in DEFAULT_RECOVERY_SETTINGS:
        if key in {"last_run_at", "last_result"}:
            continue
        if key in patch:
            data[key] = patch[key]
    data["interval_minutes"] = max(2, min(180, int(data.get("interval_minutes") or DEFAULT_RECOVERY_SETTINGS["interval_minutes"])))
    data["cooldown_minutes"] = max(0, min(1440, int(data.get("cooldown_minutes") or DEFAULT_RECOVERY_SETTINGS["cooldown_minutes"])))
    for key in ("enabled", "reconnect_missing", "resume_stalled", "recheck_completed", "cleanup_moved", "notify_manual_action"):
        data[key] = bool(data.get(key))
    fp = _recovery_settings_path()
    tmp = fp.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(fp)
    return data


def _save_recovery_run(result: dict[str, Any]) -> None:
    data = recovery_settings()
    data["last_run_at"] = _now()
    data["last_result"] = {
        "counts": result.get("counts") or {},
        "items": (result.get("items") or [])[:12],
        "reconcile": result.get("reconcile") or {},
    }
    fp = _recovery_settings_path()
    tmp = fp.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(fp)


def queue_events(limit: int = 120) -> list[dict[str, Any]]:
    limit = max(1, min(int(limit or 120), 300))
    rows: list[dict[str, Any]] = []
    items = all_items("all") + all_items("archived")
    for item in items:
        title = item.get("title") or item.get("display_title") or item.get("name") or "Torrent"
        for event in item.get("timeline") or []:
            rows.append({
                "id": f"{item.get('id')}:{event.get('event')}:{event.get('ts')}",
                "queue_id": item.get("id"),
                "title": title,
                "category": item.get("category") or "",
                "event": event.get("event") or "",
                "label": event.get("label") or "Updated",
                "detail": event.get("detail") or "",
                "tone": event.get("tone") or "info",
                "ts": int(event.get("ts") or 0),
            })
    rows.sort(key=lambda row: int(row.get("ts") or 0), reverse=True)
    return rows[:limit]


def _recovery_attempt_count(entry: dict[str, Any], action: str) -> int:
    data = entry.get("auto_recovery") or {}
    try:
        return int((data.get(action) or {}).get("attempts") or 0)
    except Exception:
        return 0


async def _record_recovery(qid: str, action: str, label: str, detail: str, tone: str = "info") -> int:
    async with _lock:
        entry = _queue.get(qid) or _history.get(qid)
        if not entry:
            return 0
        data = entry.setdefault("auto_recovery", {})
        if not isinstance(data, dict):
            data = {}
            entry["auto_recovery"] = data
        row = data.setdefault(action, {"attempts": 0})
        row["attempts"] = int(row.get("attempts") or 0) + 1
        row["last_at"] = _now()
        row["last_detail"] = detail
        _append_timeline_event(entry, action, label, detail, tone)
        _save_sync()
        return int(row["attempts"])


async def auto_recover(options: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    opts = {
        "reconnect_missing": True,
        "resume_stalled": True,
        "recheck_completed": True,
        "cleanup_moved": True,
    }
    if isinstance(options, dict):
        for key in opts:
            if key in options:
                opts[key] = bool(options[key])

    results: list[dict[str, Any]] = []
    counts = {"fixed": 0, "attempted": 0, "skipped": 0, "failed": 0}
    needs_reconcile = False
    async with _lock:
        items = [(qid, entry.copy()) for qid, entry in _queue.items()]

    def add_result(qid: str, action: str, status: str, detail: str) -> None:
        results.append({"id": qid, "action": action, "status": status, "detail": detail})
        if status in counts:
            counts[status] += 1
        elif status == "fixed":
            counts["fixed"] += 1

    for qid, entry in items:
        if is_user_paused(entry) or entry.get("move_interrupted"):
            continue
        status = str(entry.get("status") or "").lower()
        progress = float(entry.get("progress") or 0)
        tid = entry.get("transmission_id")
        info_hash = entry.get("info_hash") or entry.get("transmission_hash") or ""

        if opts["reconnect_missing"] and tid is None and info_hash and status in _POLL_STATUSES:
            try:
                found_tid = await transmission.find_id_by_hash(info_hash)
            except Exception as e:
                await _record_recovery(qid, "auto_reconnect_failed", "Auto-reconnect failed", str(e), "warn")
                add_result(qid, "reconnect", "failed", str(e))
                continue
            if found_tid is not None:
                async with _lock:
                    if qid in _queue:
                        _queue[qid]["transmission_id"] = found_tid
                        _queue[qid]["updated_at"] = _now()
                        _save_sync()
                await _record_recovery(qid, "auto_reconnect", "Transmission reconnected", f"Matched by info hash as Transmission #{found_tid}.", "ok")
                events.publish("queue.changed", {"source": "torrent", "id": qid, "status": status, "reason": "auto_reconnect"})
                tid = found_tid
                counts["fixed"] += 1
                results.append({"id": qid, "action": "reconnect", "status": "fixed", "detail": f"Transmission #{found_tid}"})

        if opts["resume_stalled"] and status in {"stalled", "stopped", "paused"} and progress < 100:
            if _recovery_attempt_count(entry, "auto_resume") >= 1:
                await _record_recovery(qid, "manual_action_needed", "Manual action needed", "Auto-resume was already attempted once.", "warn")
                add_result(qid, "resume", "skipped", "Auto-resume was already attempted once.")
                continue
            if tid is None and info_hash:
                try:
                    tid = await transmission.find_id_by_hash(info_hash)
                except Exception:
                    tid = None
            if tid is None:
                await _record_recovery(qid, "manual_action_needed", "Manual action needed", "No matching Transmission torrent was found to resume.", "warn")
                add_result(qid, "resume", "skipped", "No Transmission torrent found.")
                continue
            try:
                await transmission.start(tid)
                await _record_recovery(qid, "auto_resume", "Auto-resume attempted", f"Started Transmission #{tid}.", "info")
                await _update(qid, "queued", extra={"transmission_id": tid, "status_message": "Auto-resume requested", "diagnostic": "", "error": None})
                add_result(qid, "resume", "attempted", f"Started Transmission #{tid}.")
            except Exception as e:
                await _record_recovery(qid, "auto_resume_failed", "Auto-resume failed", str(e), "bad")
                add_result(qid, "resume", "failed", str(e))

        if opts["recheck_completed"] and (status in {"finalising", "staging_missing"} or (progress >= 100 and status in _POLL_STATUSES)):
            if _recovery_attempt_count(entry, "auto_recheck") >= 3:
                await _record_recovery(qid, "manual_action_needed", "Manual action needed", "Auto-recheck has already run three times.", "warn")
                add_result(qid, "recheck", "skipped", "Auto-recheck limit reached.")
                continue
            if tid is None and info_hash:
                try:
                    tid = await transmission.find_id_by_hash(info_hash)
                except Exception:
                    tid = None
            try:
                if tid is not None:
                    await transmission.verify(tid)
                    detail = f"Transmission #{tid} verify requested."
                else:
                    detail = "No Transmission record found; Atrium will reconcile local staging files."
                await _record_recovery(qid, "auto_recheck", "Recheck started", detail, "info")
                needs_reconcile = True
                add_result(qid, "recheck", "attempted", detail)
            except Exception as e:
                await _record_recovery(qid, "auto_recheck_failed", "Recheck failed", str(e), "bad")
                add_result(qid, "recheck", "failed", str(e))

        if opts["cleanup_moved"] and status in _MOVED_STATUSES and entry.get("transmission_id") is not None and not entry.get("transmission_cleaned_at"):
            result = await cleanup_transmission(qid)
            if result in {"cleaned", "noop"}:
                await _record_recovery(qid, "auto_cleanup", "Auto-cleanup completed", "Moved Transmission record cleaned without deleting files.", "ok")
                add_result(qid, "cleanup", "fixed", result)
            else:
                await _record_recovery(qid, "auto_cleanup_failed", "Auto-cleanup failed", result, "warn")
                add_result(qid, "cleanup", "failed", result)

    reconcile_result = {"recovered": 0, "orphaned": 0, "updated": 0}
    if needs_reconcile:
        reconcile_result = await reconcile_once()
        counts["fixed"] += int(reconcile_result.get("recovered") or 0)
    result = {"ok": True, "options": opts, "counts": counts, "items": results[:80], "reconcile": reconcile_result}
    _save_recovery_run(result)
    return result


async def recovery_loop() -> None:
    while True:
        try:
            settings = recovery_settings()
            interval = int(settings.get("interval_minutes") or DEFAULT_RECOVERY_SETTINGS["interval_minutes"]) * 60
            if settings.get("enabled"):
                last_run = int(settings.get("last_run_at") or 0)
                cooldown = int(settings.get("cooldown_minutes") or 0) * 60
                now = _now()
                if not last_run or now - last_run >= max(interval, cooldown):
                    result = await auto_recover(settings)
                    counts = result.get("counts") or {}
                    if counts.get("fixed") or counts.get("attempted") or counts.get("failed"):
                        logger.info("Queue auto-recovery run counts=%s", counts)
            await asyncio.sleep(max(120, interval if "interval" in locals() else 600))
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.warning("Queue recovery loop error: %s", e)
            await asyncio.sleep(300)


_EBOOK_EXTS = {
    ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".djvu", ".fb2",
    ".cbz", ".cbr", ".doc", ".docx", ".rtf", ".html", ".htm",
}
_EBOOK_SIDECAR_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".nfo", ".opf"}


def _is_probable_payload(path: Path) -> bool:
    name = path.name.lower()
    ext = path.suffix.lower()
    if ext in _IGNORED_EXTS:
        return False
    if ext in _SUPPLEMENTAL_EXTS:
        return False
    if name.endswith(".part") or name.endswith(".tmp"):
        return False
    if "sample" in name and ext in {".mkv", ".mp4", ".avi", ".mov", ".m4v"}:
        try:
            return path.stat().st_size >= 100 * 1024 * 1024
        except Exception:
            return False
    if ext in _PAYLOAD_EXTS:
        return True
    try:
        return path.stat().st_size > 0
    except Exception:
        return False


def _payload_files(root: Path, limit: int = 200) -> list[Path]:
    files: list[Path] = []
    try:
        if not root.exists() or not root.is_dir():
            return files
        for p in root.rglob("*"):
            if not p.is_file():
                continue
            if _is_probable_payload(p):
                files.append(p)
                if len(files) >= limit:
                    break
    except Exception:
        return []
    return files


def _staging_has_payload(root: Path) -> bool:
    return bool(_payload_files(root, limit=1))


def _relative_payloads(root: Path, files: list[Path]) -> list[str]:
    rels: list[str] = []
    for p in files[:50]:
        try:
            rels.append(str(p.relative_to(root)))
        except Exception:
            rels.append(str(p))
    return rels


def _safe_child(parent: Path, child_name: str) -> Optional[Path]:
    name = (child_name or "").strip()
    if not name:
        return None
    try:
        child = (parent / name).resolve()
        base = parent.resolve()
    except Exception:
        return None
    if child == base or str(child).startswith(str(base) + "/"):
        return child
    return None


def _candidate_dirs(entry: dict[str, Any], info: Optional[dict[str, Any]] = None) -> list[Path]:
    settings = get_settings()
    candidates: list[Path] = []

    def add(path_value: Any) -> None:
        if not path_value:
            return
        try:
            p = Path(str(path_value))
        except Exception:
            return
        if p not in candidates:
            candidates.append(p)

    add(entry.get("canonical_staging_dir"))
    add(entry.get("staging_dir"))
    add(entry.get("download_dir"))
    if info:
        download_dir = _managed_staging_dir(info.get("download_dir") or "")
        if download_dir:
            add(download_dir)
            child = _safe_child(download_dir, info.get("name") or "")
            if child:
                add(child)

    qid = entry.get("id") or ""
    if qid:
        try:
            for sibling in settings.staging_base_dir.glob(f"{qid}_*"):
                add(sibling)
        except Exception:
            pass
    return candidates


def _find_payload_root(entry: dict[str, Any], info: Optional[dict[str, Any]] = None) -> Optional[tuple[Path, list[Path]]]:
    for candidate in _candidate_dirs(entry, info):
        files = _payload_files(candidate)
        if files:
            return candidate, files
    return None


def _remove_managed_staging_paths(entry: dict[str, Any]) -> None:
    settings = get_settings()
    try:
        base = settings.staging_base_dir.resolve()
    except Exception:
        return
    for candidate in _candidate_dirs(entry):
        managed = _managed_staging_dir(str(candidate))
        if not managed:
            continue
        try:
            resolved = managed.resolve()
        except Exception:
            continue
        if resolved == base:
            continue
        try:
            if resolved.is_dir():
                shutil.rmtree(resolved, ignore_errors=True)
            elif resolved.exists():
                resolved.unlink(missing_ok=True)
        except Exception as e:
            logger.debug("Failed to remove staged torrent path %s: %s", resolved, e)


def _all_ebook_files(staging_dir: Path) -> list[Path]:
    """Return safe ebook files, ignoring harmless release sidecars."""
    files: list[Path] = []
    text_files: list[Path] = []
    try:
        for p in staging_dir.rglob("*"):
            if not p.is_file():
                continue
            suffix = p.suffix.lower()
            if suffix == ".txt":
                text_files.append(p)
                continue
            if suffix in _EBOOK_SIDECAR_EXTS:
                continue
            if suffix not in _EBOOK_EXTS:
                return []
            files.append(p)
    except Exception:
        return []
    # A lone TXT can itself be the book. Alongside a stronger format it is
    # normally release notes and should not become a duplicate library item.
    return files or text_files


def _reuse_completed_audiobook(info_hash: str, requester: str) -> dict[str, Any] | None:
    if not info_hash or not requester.strip():
        return None
    from app.services.books import audiobook_access

    root = get_settings().final_audiobooks_dir.resolve()
    for entry in list(_queue.values()) + list(_history.values()):
        if entry.get("info_hash") != info_hash or entry.get("status") != "moved" or entry.get("move_errors"):
            continue
        paths = [Path(path) for path in entry.get("moved_paths", ())]
        if not paths or not all(path.is_file() and path.resolve().is_relative_to(root) for path in paths):
            continue
        users = _requester_list(entry)
        if requester.casefold() not in {user.casefold() for user in users}:
            users.append(requester)
        entry["requested_by_users"] = users
        entry["requested_by"] = users[0]
        audiobook_access.record(paths, users)
        _remember_history_sync(entry)
        _save_sync()
        events.publish("files.changed", {"source": "torrent", "path": str(root)})
        return {**entry, "reused": True}
    return None


async def add(title: str, magnet: str, info_hash: str, category: str, requested_by: str = "",
              kindle_user_id: str = "", kindle_email: str = "",
              kindle_requested: bool = False, kobo_device_ids: str = "",
              book_auto_import: bool = False, workflow_owner: str = "",
              media_title: str = "", media_author: str = "", media_year: str = "",
              media_cover_url: str = "",
              requested_season: int = 0, requested_episode: int = 0,
              fallback_candidates: Optional[list[dict[str, Any]]] = None) -> dict[str, Any]:
    async with _lock:
        settings = get_settings()

        # Block duplicates only for active entries; allow re-queue of failed/done/cancelled
        if info_hash and info_hash in _btih_index:
            existing_id = _btih_index[info_hash]
            if existing_id in _queue:
                existing = _queue[existing_id]
                if existing.get("status") not in _TERMINAL_STATUSES:
                    users = _requester_list(existing)
                    requester = (requested_by or "").strip()
                    changed = False
                    if requester and requester.lower() not in {u.lower() for u in users}:
                        users.append(requester)
                        existing["requested_by_users"] = users
                        existing["requested_by"] = users[0]
                        existing["shared_request"] = len(users) > 1
                        existing["status_message"] = existing.get("status_message") or "Already downloading"
                        changed = True
                    if book_auto_import and not existing.get("book_auto_import"):
                        existing["book_auto_import"] = True
                        existing["workflow_owner"] = workflow_owner or "books"
                        changed = True
                    if kindle_user_id:
                        existing["kindle_user_id"] = kindle_user_id
                        existing["kindle_email"] = kindle_email or existing.get("kindle_email") or ""
                        existing["kindle_requested"] = bool(kindle_requested)
                        changed = True
                    if kobo_device_ids:
                        existing["kindle_user_id"] = kindle_user_id or existing.get("kindle_user_id") or ""
                        existing["kobo_device_ids"] = kobo_device_ids
                        changed = True
                    for key, value in {
                        "media_title": media_title,
                        "media_author": media_author,
                        "media_year": media_year,
                        "media_cover_url": media_cover_url,
                        "requested_season": int(requested_season or 0),
                        "requested_episode": int(requested_episode or 0),
                    }.items():
                        if value and not existing.get(key):
                            existing[key] = value
                            changed = True
                    if changed:
                        existing["updated_at"] = _now()
                        _save_sync()
                        events.publish("queue.changed", {"source": "torrent", "id": existing_id, "status": existing.get("status"), "reason": "shared_request"})
                    return existing
                # Stale entry — remove it so we can create a fresh one
                _btih_index.pop(info_hash, None)

        if category == "audiobooks" and (existing := _reuse_completed_audiobook(info_hash, requested_by)):
            return existing

        qid = secrets.token_hex(8)
        staging_dir = settings.staging_base_dir / f"{qid}_{_safe_title(title)}"

        entry: dict[str, Any] = {
            "id": qid,
            "title": title,
            "original_title": title,
            "display_title": title,
            "magnet": magnet,
            "info_hash": info_hash,
            "transmission_hash": info_hash,
            "transmission_name": "",
            "category": category,
            "staging_dir": str(staging_dir),
            "canonical_staging_dir": str(staging_dir),
            "download_dir": str(staging_dir),
            "final_destination_path": "",
            "payload_files": [],
            "transmission_id": None,
            "status": "queued",
            "lifecycle_status": "queued",
            "progress": 0.0,
            "rate_download_kib": None,
            "rate_upload_kib": None,
            "eta": None,
            "error": None,
            "requested_by": requested_by,
            "requested_by_users": [requested_by] if requested_by else [],
            # Per-user Kindle auto-send flag. Set to a Jellyfin user id when
            # the request came from the Books page PirateBay row with
            # "Send to Kindle" toggled. Poll loop consumes + clears it.
            "kindle_user_id": kindle_user_id or "",
            # Optional target selector for auto-send. Empty preserves legacy
            # first-linked-address behavior; "__all__" sends to all linked.
            "kindle_email": kindle_email or "",
            # Whether a Kindle send was actually requested (distinguishes a
            # Kobo-only auto-send, which still needs the user id above).
            "kindle_requested": bool(kindle_requested or (kindle_user_id and not kobo_device_ids)),
            # Comma-separated Kobo receiver device ids to deliver to on ready.
            "kobo_device_ids": kobo_device_ids or "",
            # Books owns ebook acquisition even though Transmission performs
            # the transfer. Ebook-only payloads can therefore bypass the
            # movie/TV review workflow and import directly into Books.
            "book_auto_import": bool(book_auto_import),
            "workflow_owner": workflow_owner or "",
            "media_title": (media_title or "")[:300],
            "media_author": (media_author or "")[:240],
            "media_year": (media_year or "")[:16],
            "media_cover_url": (media_cover_url or "")[:2000],
            "requested_season": int(requested_season or 0),
            "requested_episode": int(requested_episode or 0),
            "fallback_candidates": (fallback_candidates or [])[:4],
            "fallback_index": 0,
            "created_at": _now(),
            "updated_at": _now(),
            # The queue poller runs independently from the background task
            # that adds the magnet to Transmission. Give that task time to
            # finish before treating a missing Transmission id as a failure.
            "startup_grace_until": _now() + _STARTUP_GRACE_SECONDS,
            "completed_at": None,
            "reviewed_at": None,
            "moved_at": None,
            "failed_at": None,
        }
        _append_timeline_event(entry, "queued", "Queued", "Download was added to Atrium.", "info")
        _queue[qid] = entry
        _order.insert(0, qid)
        if info_hash:
            _btih_index[info_hash] = qid

        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "queued", "reason": "created"})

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
                info = await transmission.get_info(tid)
                async with _lock:
                    if qid in _queue:
                        _queue[qid]["transmission_id"] = tid
                        _queue[qid]["download_dir"] = info.get("download_dir") or _queue[qid].get("download_dir") or ""
                        _queue[qid]["transmission_name"] = info.get("name") or _queue[qid].get("transmission_name") or ""
                        _queue[qid]["transmission_hash"] = info.get("hash") or _queue[qid].get("transmission_hash") or entry.get("info_hash") or ""
                        _queue[qid]["started_at"] = _queue[qid].get("started_at") or _now()
                        _append_timeline_event(_queue[qid], "started", "Started", "Transmission accepted the torrent.", "info")
                        _save_sync()

                # Transmission normally autostarts new magnets, but explicitly
                # start here so daemon/session settings cannot leave user-
                # requested downloads paused.
                await transmission.start(tid)

        await _update(qid, "downloading", progress=0.0)
        asyncio.create_task(_auto_resume_after_add(qid))
    except Exception as e:
        logger.exception("Failed to start download %s", qid)
        await _update(qid, "failed", error=str(e))


def _magnet_info_hash(magnet: str) -> str:
    match = re.search(r"(?i)btih:([a-f0-9]{40})", str(magnet or ""))
    return match.group(1).lower() if match else ""


async def _switch_to_fallback(qid: str, entry: dict[str, Any], old_tid: int) -> bool:
    candidates = entry.get("fallback_candidates") or []
    index = int(entry.get("fallback_index") or 0)
    while index < len(candidates):
        candidate = candidates[index] if isinstance(candidates[index], dict) else {}
        index += 1
        magnet = str(candidate.get("magnet") or "").strip()
        info_hash = _magnet_info_hash(magnet)
        if not magnet.startswith("magnet:") or not info_hash or info_hash == entry.get("info_hash"):
            continue
        try:
            await transmission.remove(old_tid, delete_data=True)
        except Exception as e:
            logger.warning("Could not remove unavailable torrent %s before fallback: %s", old_tid, e)
        async with _lock:
            current = _queue.get(qid)
            if not current:
                return False
            previous_hash = str(current.get("info_hash") or "").lower()
            if previous_hash and _btih_index.get(previous_hash) == qid:
                _btih_index.pop(previous_hash, None)
            current.update({
                "magnet": magnet,
                "info_hash": info_hash,
                "transmission_hash": info_hash,
                "transmission_id": None,
                "transmission_name": "",
                "fallback_index": index,
                "metadata_wait_started_at": None,
                "last_transfer_recovery_at": 0,
                "status": "queued",
                "lifecycle_status": "queued",
                "status_message": f"Trying alternate source {index} of {len(candidates)}",
                "diagnostic": "The previous magnet could not obtain metadata, so Atrium selected another exact match automatically.",
                "error": None,
                "source_unavailable": False,
                "updated_at": _now(),
            })
            _btih_index[info_hash] = qid
            _append_timeline_event(current, "fallback", "Alternate source", current["status_message"], "warn")
            _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "queued", "reason": "fallback"})
        asyncio.create_task(_start_download(qid))
        return True
    return False


async def _auto_resume_after_add(qid: str, delay: float = 8.0) -> None:
    await asyncio.sleep(delay)
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        status = str(entry.get("status") or "").lower()
        state = str(entry.get("transmission_state") or "").lower()
        progress = float(entry.get("progress") or 0)
    if progress >= 100 or status in _READY_STATUSES or status in _TERMINAL_STATUSES:
        return
    if is_user_paused(entry):
        return
    if status in {"paused", "stalled", "stopped"} or state in {"paused", "stopped"}:
        await resume(qid)


def _staging_has_files(staging_dir: Path) -> bool:
    """Backward-compatible alias for payload-aware recursive detection."""
    return _staging_has_payload(staging_dir)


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


def _queue_id_from_staging_path(path: Path) -> Optional[str]:
    settings = get_settings()
    try:
        rel = path.resolve().relative_to(settings.staging_base_dir.resolve())
    except Exception:
        return None
    first = rel.parts[0] if rel.parts else path.name
    m = re.match(r"^([0-9a-fA-F]{12,32})(?:_|$)", first)
    return m.group(1).lower() if m else None


def _existing_queue_id_for_transmission(info: dict[str, Any]) -> Optional[str]:
    tid = info.get("id")
    info_hash = (info.get("hash") or "").lower()
    qid_from_path = None
    managed = _managed_staging_dir(info.get("download_dir") or "")
    if managed:
        qid_from_path = _queue_id_from_staging_path(managed)
    for qid, entry in _queue.items():
        if tid is not None and entry.get("transmission_id") == tid:
            return qid
        if info_hash and (entry.get("info_hash") or "").lower() == info_hash:
            return qid
        if info_hash and (entry.get("transmission_hash") or "").lower() == info_hash:
            return qid
        if qid_from_path and qid == qid_from_path:
            return qid
    return None


def _is_complete_transmission_info(info: Optional[dict[str, Any]]) -> bool:
    if not info:
        return False
    pct = info.get("percent")
    state = (info.get("state") or "").lower()
    return pct is not None and pct >= 100.0 and state in {"finished", "seeding", "idle", "stopped"}


def _clean_eta(eta: Any, pct: Optional[float]) -> Optional[str]:
    if pct is not None and pct >= 100.0:
        return None
    value = str(eta or "").strip()
    if not value:
        return None
    if value.lower() in {"0", "0s", "0 sec", "0 secs", "0 second", "0 seconds", "done", "unknown", "n/a", "none"}:
        return None
    return value


def _is_verifying_state(state: str) -> bool:
    return state.startswith("verif") or state in {"check waiting", "checking"}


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
        found = _find_payload_root(entry, info)
        async with _lock:
            if qid in _queue:
                _queue[qid]["transmission_id"] = tid
                _queue[qid]["download_dir"] = existing_dir
                _queue[qid]["transmission_name"] = info.get("name") or _queue[qid].get("transmission_name") or ""
                _queue[qid]["transmission_hash"] = info.get("hash") or _queue[qid].get("transmission_hash") or info_hash
                if found:
                    root, files = found
                    _queue[qid]["staging_dir"] = str(root)
                    _queue[qid]["canonical_staging_dir"] = str(root)
                    _queue[qid]["payload_files"] = _relative_payloads(root, files)
                _save_sync()
        pct = info.get("percent") or 0.0
        state = (info.get("state") or "").lower()
        if state in ("seeding", "finished", "idle") and pct >= 100.0 and found:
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
            found = _find_payload_root({**entry, "staging_dir": resolved, "canonical_staging_dir": resolved}, info)
            if found:
                root, files = found
                async with _lock:
                    if qid in _queue:
                        _queue[qid]["transmission_id"] = tid
                        _queue[qid]["staging_dir"] = str(root)
                        _queue[qid]["canonical_staging_dir"] = str(root)
                        _queue[qid]["download_dir"] = resolved
                        _queue[qid]["transmission_name"] = info.get("name") or _queue[qid].get("transmission_name") or ""
                        _queue[qid]["transmission_hash"] = info.get("hash") or _queue[qid].get("transmission_hash") or info_hash
                        _queue[qid]["payload_files"] = _relative_payloads(root, files)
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
    should_publish = False
    event_payload: dict[str, Any] = {}
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        old_status = entry.get("status")
        recovered_terminal = extra and extra.get("recovered_from_terminal_status") == old_status
        if old_status in {"cancelled", "removed"} and status not in {old_status, "removed"} and not recovered_terminal:
            logger.info("Ignoring stale torrent update qid=%s old_status=%s attempted_status=%s", qid, old_status, status)
            return
        old_bucket = int(float(entry.get("progress") or 0) // 5)
        entry["status"] = status
        entry["lifecycle_status"] = _lifecycle_for_status(status)
        if progress is not None:
            entry["progress"] = max(0.0, min(100.0, progress))
        if error is not None:
            entry["error"] = error
        if extra:
            entry.update(extra)
        now = _now()
        if status == "ready" and old_status != "ready":
            if int(entry.get("automation_attempts") or 0) > 0:
                entry["automation_state"] = "recovered"
                entry["automation_recovery_enabled"] = False
                entry["automation_next_retry_at"] = 0
                entry["automation_message"] = f"Recovered automatically on attempt {entry['automation_attempts']} of {_AUTOMATION_RETRY_LIMIT}"
            entry.setdefault("completed_at", now)
            if not entry.get("completed_at"):
                entry["completed_at"] = now
            _append_timeline_event(entry, "completed", "Downloaded", "Payload files are ready for review.", "ok")
        if status == "failed":
            # Only failures produced while this recovery lifecycle is active
            # are retried in the background. Historical failed rows loaded
            # from disk must never spring back to life after an upgrade.
            entry["automation_recovery_enabled"] = True
            entry.setdefault("failed_at", now)
            if not entry.get("failed_at"):
                entry["failed_at"] = now
            _append_timeline_event(entry, "failed", "Failed", error or entry.get("error") or "Needs attention.", "bad")
        if status == "staging_missing":
            entry["automation_recovery_enabled"] = True
        if status in {"stalled", "stopped", "paused"} and old_status != status:
            _append_timeline_event(entry, "paused", "Paused", "Transmission is not actively transferring.", "warn")
        if status == "queued" and old_status != "queued":
            _append_timeline_event(entry, "queued", "Queued", entry.get("status_message") or "Queued for Transmission.", "info")
        if status == "downloading" and old_status != "downloading":
            _append_timeline_event(entry, "downloading", "Downloading", _transfer_detail(entry, float(entry.get("progress") or 0)) or "Transfer is active.", "info")
        entry["updated_at"] = now
        if status in _TERMINAL_STATUSES:
            _remember_history_sync(entry)
        _save_sync()
        new_bucket = int(float(entry.get("progress") or 0) // 5)
        should_publish = old_status != status or old_bucket != new_bucket or error is not None
        event_payload = {
            "source": "torrent",
            "id": qid,
            "status": status,
            "old_status": old_status,
            "progress": entry.get("progress"),
            "ui_state": _display_state(entry).get("ui_state"),
        }
    if status in _READY_STATUSES and old_status not in _READY_STATUSES and old_status != "moving":
        _import_ready.set()
    if should_publish:
        events.publish("queue.changed", event_payload)


async def cancel(qid: str, delete_data: bool = True) -> bool:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return False
        tid = entry.get("transmission_id")
        entry["status"] = "cancelled"
        entry["lifecycle_status"] = "cancelled"
        entry["updated_at"] = _now()
        _append_timeline_event(entry, "cancelled", "Cancelled", "Download was cancelled and removed from active work.", "warn")
        _remember_history_sync(entry)
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "cancelled", "reason": "cancelled"})

    if tid is not None:
        try:
            await transmission.remove(tid, delete_data=delete_data)
        except Exception as e:
            logger.warning("Transmission remove %s failed: %s", tid, e)
    return True


def is_user_paused(entry: dict[str, Any]) -> bool:
    """True while the user has paused this download on purpose.

    Pollers, reconcile and auto-recovery must leave these alone, otherwise
    they restart the torrent a few seconds after the user paused it.
    """
    return bool(entry.get("user_paused")) and str(entry.get("status") or "").lower() == "paused"


async def pause(qid: str) -> Optional[dict[str, Any]]:
    """Stop the torrent in Transmission and keep it paused until resumed.

    Returns the updated entry, or None when the item does not exist.
    Raises ValueError when the item is not an in-progress download.
    """
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return None
        status = str(entry.get("status") or "").lower()
        progress = float(entry.get("progress") or 0)
        if is_user_paused(entry):
            return _serialize(entry)
        if status not in {"queued", "downloading", "stalled", "stopped", "paused"} or progress >= 100.0:
            raise ValueError("Only downloads that are still in progress can be paused")
        tid = entry.get("transmission_id")
        info_hash = entry.get("info_hash") or entry.get("transmission_hash") or ""

    if tid is None and info_hash:
        try:
            tid = await transmission.find_id_by_hash(info_hash)
        except Exception as e:
            logger.warning("Transmission find for pause %s failed: %s", qid, e)
            tid = None
    if tid is None:
        raise ValueError("This download is still being added to Transmission. Try again in a few seconds.")
    await transmission.stop(tid)

    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return None
        entry["user_paused"] = True
        entry["paused_at"] = _now()
        _append_timeline_event(entry, "user_paused", "Paused", "Download paused. It stays paused until you resume it.", "info")
    await _update(
        qid,
        "paused",
        extra={
            "transmission_id": tid,
            "status_message": "Paused",
            "diagnostic": "",
            "error": None,
            "eta": None,
            "eta_seconds": None,
            "rate_download_kib": 0,
            "rate_upload_kib": 0,
        },
    )
    current = get_item(qid)
    return _serialize(current) if current else None


async def resume(qid: str) -> bool:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return False
        tid = entry.get("transmission_id")
        info_hash = entry.get("info_hash") or entry.get("transmission_hash") or ""
        was_user_paused = is_user_paused(entry)
        kept_progress = float(entry.get("progress") or 0)

    if tid is None and info_hash:
        try:
            tid = await transmission.find_id_by_hash(info_hash)
        except Exception as e:
            logger.warning("Transmission find for resume %s failed: %s", qid, e)
            tid = None
    if tid is None:
        return False

    try:
        await transmission.start(tid)
    except Exception as e:
        logger.warning("Transmission start %s failed: %s", tid, e)
        return False

    if was_user_paused:
        async with _lock:
            entry = _queue.get(qid)
            if entry:
                entry["user_paused"] = False
                entry["paused_at"] = None
                _append_timeline_event(entry, "user_resumed", "Resumed", "Download resumed.", "info")
        await _update(
            qid,
            "downloading",
            progress=kept_progress,
            extra={
                "transmission_id": tid,
                "status_message": "Resuming",
                "diagnostic": "",
                "error": None,
                "last_transfer_recovery_at": _now(),
            },
        )
        return True

    await _update(
        qid,
        "queued",
        progress=0.0,
        extra={
            "transmission_id": tid,
            "status_message": "Resume requested - waiting for Transmission metadata",
            "diagnostic": "Transmission was asked to resume. If no peers or file list appear, this magnet may be unavailable.",
            "error": None,
            "eta": None,
            "eta_seconds": None,
            "remaining_bytes": None,
        },
    )
    return True


async def retry_existing(qid: str, *, automatic: bool = False) -> Optional[dict[str, Any]]:
    old_tid = None
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return None
        attempts = int(entry.get("automation_attempts") or 0)
        if automatic:
            attempts += 1
        else:
            attempts = 0
        old_tid = entry.get("transmission_id")
        info_hash = (entry.get("info_hash") or entry.get("transmission_hash") or "").lower()
        entry.update({
            "status": "queued",
            "lifecycle_status": "queued",
            "progress": 0.0,
            "rate_download_kib": None,
            "rate_upload_kib": None,
            "eta": None,
            "error": None,
            "status_message": (
                f"Automatic retry {attempts} of {_AUTOMATION_RETRY_LIMIT} queued"
                if automatic else "Retry queued"
            ),
            "diagnostic": "",
            "transmission_id": None,
            "transmission_state": "",
            "payload_files": [],
            "ready_missing_count": 0,
            "ready_missing_first_seen_at": None,
            "ready_missing_last_log_at": None,
            "failed_at": None,
            "automation_attempts": attempts,
            "automation_state": "retrying" if automatic else "",
            "automation_message": (
                f"Atrium is retrying automatically · attempt {attempts} of {_AUTOMATION_RETRY_LIMIT}"
                if automatic else ""
            ),
            "automation_next_retry_at": _now() + _AUTOMATION_RETRY_COOLDOWN if automatic else 0,
            "updated_at": _now(),
        })
        _append_timeline_event(
            entry,
            "auto_retry" if automatic else "retry",
            f"Automatic retry {attempts}/{_AUTOMATION_RETRY_LIMIT}" if automatic else "Retried",
            "Atrium queued a fresh Transmission attempt." if automatic else "A fresh Transmission attempt was queued.",
            "warn" if automatic else "info",
        )
        if info_hash:
            entry["info_hash"] = info_hash
            _btih_index[info_hash] = qid
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "queued", "reason": "retry"})

    if old_tid is not None:
        try:
            await transmission.remove(old_tid, delete_data=False)
        except Exception as e:
            logger.warning("Transmission remove before retry %s failed: %s", old_tid, e)

    asyncio.create_task(_start_download(qid))
    return get_item(qid)


async def _remove_after_automation_failures(qid: str, reason: str = "") -> Optional[dict[str, Any]]:
    """Remove an exhausted automatic job and retain a short user-facing audit notice."""
    async with _lock:
        entry = _queue.pop(qid, None)
        if not entry:
            return None
        try:
            _order.remove(qid)
        except ValueError:
            pass
        info_hash = str(entry.get("info_hash") or "").lower()
        if info_hash:
            _btih_index.pop(info_hash, None)
        now = _now()
        entry.update({
            "status": "removed",
            "lifecycle_status": "removed",
            "automation_attempts": _AUTOMATION_RETRY_LIMIT,
            "automation_state": "removed",
            "automation_message": f"Removed after {_AUTOMATION_RETRY_LIMIT} automatic attempts",
            "automation_removed_at": now,
            "automation_last_error": (reason or entry.get("automation_last_error") or entry.get("error") or "Automatic recovery failed")[:500],
            "status_message": f"Removed after {_AUTOMATION_RETRY_LIMIT} automatic retry attempts",
            "updated_at": now,
        })
        _append_timeline_event(
            entry,
            "auto_removed",
            "Automatic cleanup",
            f"Atrium removed this failed request after {_AUTOMATION_RETRY_LIMIT} unsuccessful attempts.",
            "bad",
        )
        _remember_history_sync(entry, archived=True)
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "removed", "reason": "automation_exhausted"})

    tid = entry.get("transmission_id")
    if tid is not None:
        try:
            await transmission.remove(tid, delete_data=True)
        except Exception as exc:
            logger.warning("Transmission cleanup after automatic retries failed qid=%s: %s", qid, exc)
    _remove_managed_staging_paths(entry)
    return _serialize(entry)


async def record_automation_failure(qid: str, reason: str = "") -> Optional[dict[str, Any]]:
    """Persist an auto-import failure so browser reloads cannot reset its retry limit."""
    now = _now()
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return None
        attempts = int(entry.get("automation_attempts") or 0) + 1
        entry.update({
            "automation_attempts": attempts,
            "automation_state": "retrying" if attempts < _AUTOMATION_RETRY_LIMIT else "exhausted",
            "automation_last_error": (reason or "Automatic import failed")[:500],
            "automation_next_retry_at": now + _AUTOMATION_RETRY_COOLDOWN,
            "automation_message": (
                f"Automatic import attempt {attempts} of {_AUTOMATION_RETRY_LIMIT} failed · retrying soon"
                if attempts < _AUTOMATION_RETRY_LIMIT
                else f"Automatic import failed {_AUTOMATION_RETRY_LIMIT} times · removing failed item"
            ),
            "status_message": (
                f"Automatic import retry {attempts} of {_AUTOMATION_RETRY_LIMIT} scheduled"
                if attempts < _AUTOMATION_RETRY_LIMIT else "Automatic retries exhausted"
            ),
            "updated_at": now,
        })
        _append_timeline_event(
            entry,
            "auto_import_failed",
            f"Automatic import {attempts}/{_AUTOMATION_RETRY_LIMIT}",
            reason or "The automatic import did not finish.",
            "warn" if attempts < _AUTOMATION_RETRY_LIMIT else "bad",
        )
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": entry.get("status"), "reason": "automation_retry"})
    if attempts >= _AUTOMATION_RETRY_LIMIT:
        removed = await _remove_after_automation_failures(qid, reason)
        return {"removed": True, "attempts": attempts, "max_attempts": _AUTOMATION_RETRY_LIMIT, "item": removed}
    return {"removed": False, "attempts": attempts, "max_attempts": _AUTOMATION_RETRY_LIMIT, "item": _serialize(entry)}


async def retry_failed_items() -> int:
    """Retry ordinary failed torrent jobs three times, then clean up their staged data."""
    now = _now()
    async with _lock:
        failed = [
            (qid, int(entry.get("automation_attempts") or 0), int(entry.get("automation_next_retry_at") or 0))
            for qid, entry in _queue.items()
            if str(entry.get("status") or "").lower() in {"failed", "staging_missing"}
            and bool(entry.get("automation_recovery_enabled"))
            and not _is_engine_unavailable_failure(entry)
            and entry.get("workflow_owner") != "books"
        ]
    exhausted = [qid for qid, attempts, _ in failed if attempts >= _AUTOMATION_RETRY_LIMIT]
    for qid in exhausted:
        await _remove_after_automation_failures(qid)
    candidates = [qid for qid, attempts, retry_at in failed if attempts < _AUTOMATION_RETRY_LIMIT and retry_at <= now]
    if not candidates or not await transmission.is_available():
        return 0
    retried = 0
    for qid in candidates:
        if await retry_existing(qid, automatic=True):
            retried += 1
    return retried


def automation_notices(limit: int = 12) -> list[dict[str, Any]]:
    cutoff = _now() - _AUTOMATION_NOTICE_TTL
    rows = []
    for qid in _history_order:
        entry = _history.get(qid)
        if not entry or int(entry.get("automation_removed_at") or 0) < cutoff:
            continue
        rows.append({
            "id": qid,
            "title": entry.get("title") or entry.get("display_title") or entry.get("name") or "Failed torrent",
            "message": entry.get("automation_message") or f"Removed after {_AUTOMATION_RETRY_LIMIT} automatic attempts",
            "reason": entry.get("automation_last_error") or entry.get("error") or "",
            "attempts": int(entry.get("automation_attempts") or _AUTOMATION_RETRY_LIMIT),
            "removed_at": entry.get("automation_removed_at"),
            "requested_by": entry.get("requested_by"),
            "requested_by_users": _requester_list(entry),
        })
        if len(rows) >= max(1, limit):
            break
    return rows


def _is_engine_unavailable_failure(entry: dict[str, Any]) -> bool:
    text = " ".join(str(entry.get(key) or "") for key in ("error", "diagnostic", "status_message")).lower()
    return str(entry.get("status") or "").lower() == "failed" and (
        "could not connect to server" in text
        or "connection refused" in text
        or ("transmission" in text and "unable to send request" in text)
    )


async def retry_engine_failures() -> int:
    """Resume requests that failed only because Transmission was offline.

    Source failures remain untouched. This makes a delayed NAS mount or daemon
    restart recover transparently instead of presenting users with a false
    "find another source" error.
    """
    now = _now()
    async with _lock:
        candidates = [
            qid for qid, entry in _queue.items()
            if _is_engine_unavailable_failure(entry)
            and now - int(entry.get("engine_retry_checked_at") or 0) >= _ENGINE_RETRY_COOLDOWN
        ]
        for qid in candidates:
            _queue[qid]["engine_retry_checked_at"] = now
            if str(_queue[qid].get("category") or "").lower() in {"book", "books", "ebook", "ebooks"}:
                _queue[qid]["book_auto_import"] = True
                _queue[qid]["workflow_owner"] = "books"
        if candidates:
            _save_sync()
    if not candidates or not await transmission.is_available():
        return 0
    retried = 0
    for qid in candidates:
        if await retry_existing(qid):
            retried += 1
            async with _lock:
                entry = _queue.get(qid)
                if entry:
                    entry["status_message"] = "Download engine restored · retrying automatically"
                    entry["diagnostic"] = "Transmission is available again, so Atrium resumed this request without changing its selected source."
                    entry["engine_recovered_at"] = now
                    _append_timeline_event(entry, "engine_recovered", "Download engine restored", "The original request was retried automatically.", "ok")
                    _save_sync()
    return retried


async def dispatch_recovered_books() -> int:
    """Auto-import only ebooks revived from a confirmed engine outage."""
    async with _lock:
        candidates = [
            qid for qid, entry in _queue.items()
            if str(entry.get("status") or "").lower() in _READY_STATUSES
            and bool(entry.get("engine_recovered_at"))
            and str(entry.get("category") or "").lower() in {"book", "books", "ebook", "ebooks"}
            and not entry.get("engine_recovery_dispatch_started_at")
        ]
        now = _now()
        for qid in candidates:
            _queue[qid]["book_auto_import"] = True
            _queue[qid]["workflow_owner"] = "books"
            _queue[qid]["engine_recovery_dispatch_started_at"] = now
        if candidates:
            _save_sync()
    for qid in candidates:
        asyncio.create_task(_auto_book_dispatch(qid))
    return len(candidates)


async def mark_reviewed(qid: str) -> None:
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        if not entry.get("reviewed_at"):
            entry["reviewed_at"] = _now()
            entry["updated_at"] = entry["reviewed_at"]
            _append_timeline_event(entry, "reviewed", "Reviewed", "Move destination was approved.", "info")
            _save_sync()


async def note_needs_review(qid: str, reason: str) -> None:
    """Record why the auto-mover could not import a finished download by itself."""
    async with _lock:
        entry = _queue.get(qid)
        if not entry or entry.get("status") not in {"ready", "ready_for_review"}:
            return
        detail = str(reason or "").strip() or "Atrium could not match it confidently."
        entry["status_message"] = f"Needs review: {detail}"
        entry["updated_at"] = _now()
        _append_timeline_event(entry, "needs_review", "Needs review", detail, "warn")
        _save_sync()


async def mark_moving(qid: str, total: int = 0) -> None:
    async with _lock:
        entry = _queue.get(qid)
        if entry:
            entry["move_file_total"] = total
            entry["move_file_count"] = 0
            _append_timeline_event(entry, "moving", "Moving", "Atrium is moving files into the library.", "info")
            _save_sync()
    await _update(qid, "moving", extra={"status_message": "Moving files into your library"})


async def record_moved_file(qid: str, destination: str) -> None:
    async with _lock:
        entry = _queue.get(qid)
        if not entry or entry.get("status") != "moving":
            return
        paths = entry.setdefault("moved_paths", [])
        if destination not in paths:
            paths.append(destination)
        entry["move_file_count"] = int(entry.get("move_file_count") or 0) + 1
        entry["updated_at"] = _now()
        _save_sync()


async def recover_interrupted_moves() -> int:
    """Move workers are gone on startup. Expose the remaining payload for review."""
    interrupted = [qid for qid, entry in _queue.items() if entry.get("status") == "moving"]
    for qid in interrupted:
        await recover_interrupted_move(qid)
    return len(interrupted)


async def recover_interrupted_move(qid: str) -> None:
    entry = _queue.get(qid)
    if not entry or not (entry.get("status") == "moving" or entry.get("move_interrupted")):
        return
    staging = entry.get("staging_dir")
    payload = []
    if staging:
        root = Path(staging)
        payload = _relative_payloads(root, await asyncio.to_thread(_payload_files, root))
    message = ("The move stopped before it finished. Check the library and review the files still in staging."
               if payload else "The move stopped before Atrium could confirm completion. Check the library for the files.")
    async with _lock:
        if _queue.get(qid) is not entry or not (entry.get("status") == "moving" or entry.get("move_interrupted")):
            return
        if entry.get("status") == "moving":
            _append_timeline_event(entry, "move_interrupted", "Move interrupted", message, "warn")
    await _update(qid, "ready_for_review" if payload else "staging_missing", extra={
        "move_interrupted": True, "payload_files": payload, "status_message": message, "diagnostic": message,
    })


async def mark_move_failed(qid: str, errors: list[str]) -> None:
    """Nothing reached the library: the download stays ready (its files are still in staging)."""
    async with _lock:
        entry = _queue.get(qid)
        if entry:
            entry["move_errors"] = errors
            entry["error"] = "; ".join(errors[:3])
            _append_timeline_event(entry, "move_failed", "Move failed", "The files could not be moved into the library and are still in staging.", "error")
            _save_sync()
    await _update(qid, "ready")


async def mark_moved(qid: str, final_destination_path: str, moved_paths: list[str], errors: Optional[list[str]] = None) -> None:
    now = _now()
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        entry["status"] = "moved"
        entry["lifecycle_status"] = "moved"
        entry["progress"] = 100.0
        entry["final_destination_path"] = final_destination_path
        entry["moved_paths"] = moved_paths
        entry.pop("move_interrupted", None)
        entry["status_message"] = "Moved"
        entry["diagnostic"] = ""
        if errors:
            entry["move_errors"] = errors
            entry["error"] = "; ".join(errors[:3])
        else:
            entry["error"] = None
        entry.setdefault("completed_at", now)
        if not entry.get("completed_at"):
            entry["completed_at"] = now
        entry.setdefault("reviewed_at", now)
        if not entry.get("reviewed_at"):
            entry["reviewed_at"] = now
        entry["moved_at"] = now
        entry["updated_at"] = now
        _append_timeline_event(entry, "moved", "Moved", final_destination_path or "Moved into the library.", "ok")
        _remember_history_sync(entry)
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "moved", "reason": "moved"})
        events.publish("files.changed", {"source": "torrent", "path": final_destination_path})


async def record_audiobookshelf_scan(qid: str, result: dict[str, Any]) -> None:
    now = _now()
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return
        scan = {
            "ok": bool(result.get("ok")),
            "status": result.get("status"),
            "error": result.get("error") or "",
            "at": now,
        }
        entry["audiobookshelf_scan"] = scan
        if scan["ok"]:
            entry["audiobookshelf_scanned_at"] = now
            entry.pop("audiobookshelf_scan_warning", None)
            _append_timeline_event(entry, "scan", "Audiobookshelf scan", "Audiobookshelf scan was requested.", "ok")
        else:
            entry["audiobookshelf_scan_warning"] = "Audiobook moved successfully, but Audiobookshelf scan failed."
            _append_timeline_event(entry, "scan_failed", "Audiobookshelf scan failed", scan["error"] or "Scan request failed.", "warn")
        entry["updated_at"] = now
        _remember_history_sync(entry)
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": entry.get("status"), "reason": "audiobookshelf_scan"})


async def _recover_orphaned_transmission(info: dict[str, Any]) -> bool:
    managed = _managed_staging_dir(info.get("download_dir") or "")
    if not managed:
        return False
    qid = _queue_id_from_staging_path(managed)
    if not qid:
        return False
    if _existing_queue_id_for_transmission(info):
        return False
    found = _find_payload_root(
        {
            "id": qid,
            "staging_dir": str(managed),
            "canonical_staging_dir": str(managed),
            "download_dir": str(managed),
        },
        info,
    )
    if not found or not _is_complete_transmission_info(info):
        return False

    root, files = found
    now = _now()
    title = info.get("name") or root.name
    entry = {
        "id": qid,
        "title": title,
        "original_title": title,
        "display_title": title,
        "magnet": "",
        "info_hash": (info.get("hash") or "").lower(),
        "transmission_hash": (info.get("hash") or "").lower(),
        "transmission_name": info.get("name") or "",
        "category": "other",
        "staging_dir": str(root),
        "canonical_staging_dir": str(root),
        "download_dir": str(managed),
        "final_destination_path": "",
        "payload_files": _relative_payloads(root, files),
        "transmission_id": info.get("id"),
        "transmission_state": (info.get("state") or "").lower(),
        "status": "ready",
        "lifecycle_status": "ready_for_review",
        "progress": 100.0,
        "rate_download_kib": info.get("rate_download_kib"),
        "rate_upload_kib": info.get("rate_upload_kib"),
        "eta": info.get("eta"),
        "eta_seconds": info.get("eta_seconds"),
        "size_bytes": info.get("size_bytes"),
        "downloaded_bytes": info.get("downloaded_bytes"),
        "remaining_bytes": info.get("remaining_bytes"),
        "error": None,
        "requested_by": "",
        "kindle_user_id": "",
        "kindle_email": "",
        "kindle_requested": False,
        "kobo_device_ids": "",
        "created_at": now,
        "updated_at": now,
        "completed_at": now,
        "reviewed_at": None,
        "moved_at": None,
        "failed_at": None,
        "recovered_orphan": True,
        "recovered_at": now,
    }
    async with _lock:
        if qid in _queue or _existing_queue_id_for_transmission(info):
            return False
        _queue[qid] = entry
        _order.insert(0, qid)
        if entry["info_hash"]:
            _btih_index[entry["info_hash"]] = qid
        _save_sync()
    logger.info("Recovered orphaned completed torrent qid=%s tid=%s name=%r dir=%s", qid, info.get("id"), info.get("name"), managed)
    return True


async def reconcile_once() -> dict[str, int]:
    """Best-effort startup/manual reconciliation.

    It updates authoritative Transmission metadata, recovers local payloads
    recursively, and never moves or deletes media.
    """
    recovered = 0
    orphaned = 0
    updated = 0
    async with _lock:
        items = [(qid, entry.copy()) for qid, entry in _queue.items()]

    for qid, entry in items:
        status = entry.get("status") or ""
        if status in _MOVED_STATUSES or status == "moving" or entry.get("move_interrupted"):
            continue
        if is_user_paused(entry):
            continue
        if status in _TERMINAL_STATUSES and status not in _REVIVABLE_TERMINAL_STATUSES:
            continue

        info: Optional[dict[str, Any]] = None
        tid = entry.get("transmission_id")
        try:
            if tid is None and entry.get("info_hash"):
                tid = await transmission.find_id_by_hash(entry["info_hash"])
            if tid is not None:
                info = await transmission.get_info(tid)
        except Exception as e:
            logger.debug("Reconcile Transmission lookup failed qid=%s: %s", qid, e)

        found = _find_payload_root(entry, info)
        extra: dict[str, Any] = {}
        if tid is not None:
            extra["transmission_id"] = tid
        if info:
            extra.update({
                "download_dir": info.get("download_dir") or entry.get("download_dir") or "",
                "transmission_name": info.get("name") or entry.get("transmission_name") or "",
                "transmission_hash": info.get("hash") or entry.get("transmission_hash") or entry.get("info_hash") or "",
                "transmission_state": (info.get("state") or "").lower(),
                "rate_download_kib": info.get("rate_download_kib"),
                "rate_upload_kib": info.get("rate_upload_kib"),
                "eta": _clean_eta(info.get("eta"), info.get("percent")),
                "eta_seconds": info.get("eta_seconds"),
                "size_bytes": info.get("size_bytes"),
                "downloaded_bytes": info.get("downloaded_bytes"),
                "remaining_bytes": info.get("remaining_bytes"),
            })
        if found:
            root, files = found
            extra.update({
                "staging_dir": str(root),
                "canonical_staging_dir": str(root),
                "payload_files": _relative_payloads(root, files),
                "ready_missing_count": 0,
                "ready_missing_first_seen_at": None,
                "status_message": "Ready for review",
                "diagnostic": "",
            })

        pct = info.get("percent") if info else entry.get("progress")
        is_complete = pct is not None and pct >= 100.0
        state = (info.get("state") or "").lower() if info else ""
        if info and status in _POLL_STATUSES and not is_complete and _is_verifying_state(state):
            extra.update({
                "ready_missing_count": 0,
                "ready_missing_first_seen_at": None,
                "status_message": "Verifying local data",
                "diagnostic": "",
                "error": None,
                "eta": None,
            })
            await _update(qid, "downloading", progress=pct, extra=extra)
            updated += 1
        elif info and status in _POLL_STATUSES and not is_complete and state == "downloading":
            extra.update({
                "ready_missing_count": 0,
                "ready_missing_first_seen_at": None,
                "status_message": "",
                "diagnostic": "",
                "error": None,
            })
            await _update(qid, "downloading", progress=pct, extra=extra)
            updated += 1
        elif info and status in _POLL_STATUSES and not is_complete and state == "idle":
            extra.update({
                "ready_missing_count": 0,
                "ready_missing_first_seen_at": None,
                "status_message": "Waiting for peers",
                "diagnostic": "",
                "error": None,
                "eta": None,
            })
            await _update(qid, "downloading", progress=pct, extra=extra)
            updated += 1
        elif info and status in _POLL_STATUSES and not is_complete and state == "stopped":
            extra.update({
                "status_message": "Stopped",
                "eta": None,
            })
            await _update(qid, "stopped", progress=pct, extra=extra)
            updated += 1
        elif found and is_complete and status not in _READY_STATUSES:
            repair_extra = {**extra, "error": None, "status_message": "Ready for review", "diagnostic": ""}
            if status in _REVIVABLE_TERMINAL_STATUSES:
                repair_extra.update({"recovered_from_terminal_status": status, "recovered_at": _now()})
                logger.warning(
                    "Recovering terminal torrent record qid=%s status=%s tid=%s because complete payload is still staged",
                    qid, status, tid,
                )
            await _update(qid, "ready", progress=100.0, extra=repair_extra)
            recovered += 1
        elif is_complete and not found and status in _POLL_STATUSES:
            missing_count = int(entry.get("ready_missing_count") or 0) + 1
            extra.update({
                "ready_missing_count": missing_count,
                "ready_missing_first_seen_at": entry.get("ready_missing_first_seen_at") or _now(),
                "status_message": "Download complete. Waiting for files to become available...",
                "diagnostic": "",
                "error": None,
                "eta": None,
            })
            await _update(qid, "finalising", progress=100.0, extra=extra)
            updated += 1
        elif extra:
            await _update(qid, status or "queued", progress=pct, extra=extra)
            updated += 1

    try:
        infos = await transmission.list_all_info()
    except Exception as e:
        logger.debug("Reconcile Transmission orphan list failed: %s", e)
        infos = []
    for info in infos:
        if await _recover_orphaned_transmission(info):
            orphaned += 1

    # Adopt legacy ebook jobs that predate the Books-owned workflow. This is
    # deliberately performed after reconciliation so a completed payload has
    # its authoritative staging path before the safe importer inspects it.
    async with _lock:
        ready_books = [
            qid for qid, entry in _queue.items()
            if entry.get("status") == "ready" and entry.get("book_auto_import")
        ]
    for qid in ready_books:
        await _auto_book_dispatch(qid)

    if recovered or updated or orphaned:
        logger.info("Torrent reconcile complete recovered=%d orphaned=%d updated=%d", recovered, orphaned, updated)
    return {"recovered": recovered, "orphaned": orphaned, "updated": updated}


async def delete(qid: str) -> bool:
    async with _lock:
        if qid in _history and qid not in _queue:
            _history[qid]["archived_at"] = _now()
            _history[qid]["updated_at"] = _history[qid]["archived_at"]
            _append_timeline_event(_history[qid], "archived", "Archived", "Hidden from the main Download Center.", "info")
            _save_sync()
            events.publish("queue.changed", {"source": "torrent", "id": qid, "status": _history[qid].get("status"), "reason": "archived"})
            return True
        entry = _queue.pop(qid, None)
        if not entry:
            return False
        terminal = entry.get("status") in _TERMINAL_STATUSES
        try:
            _order.remove(qid)
        except ValueError:
            pass
        if entry.get("info_hash"):
            _btih_index.pop(entry["info_hash"], None)
        if terminal:
            _append_timeline_event(entry, "archived", "Archived", "Hidden from the main Download Center.", "info")
            _remember_history_sync(entry, archived=True)
        _save_sync()
        events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "removed" if not terminal else entry.get("status"), "reason": "archived" if terminal else "deleted"})

    # Remove from Transmission if active
    tid = entry.get("transmission_id")
    if tid is not None:
        try:
            await transmission.remove(tid, delete_data=not terminal)
        except Exception:
            pass
    if not terminal:
        _remove_managed_staging_paths(entry)
    return True


async def restore_history(qid: str) -> bool:
    async with _lock:
        entry = _history.get(qid)
        if not entry:
            return False
        entry.pop("archived_at", None)
        entry["history_entry"] = True
        entry["updated_at"] = _now()
        _append_timeline_event(entry, "restored", "Restored", "Returned to Download Center history.", "ok")
        if qid in _history_order:
            _history_order.remove(qid)
        _history_order.insert(0, qid)
        _save_sync()
        status = entry.get("status")
    events.publish("queue.changed", {"source": "torrent", "id": qid, "status": status, "reason": "restored"})
    return True


async def diagnose(qid: str) -> Optional[dict[str, Any]]:
    async with _lock:
        entry = _queue.get(qid) or _history.get(qid)
        if not entry:
            return None
        snapshot = entry.copy()
    item = _serialize(snapshot)

    tid = snapshot.get("transmission_id")
    info_hash = snapshot.get("info_hash") or snapshot.get("transmission_hash") or ""
    found_tid = tid
    tx_info: dict[str, Any] = {}
    tx_error = ""
    try:
        if found_tid is None and info_hash:
            found_tid = await transmission.find_id_by_hash(info_hash)
        if found_tid is not None:
            tx_info = await transmission.get_info(found_tid)
    except Exception as e:
        tx_error = str(e)

    tx_found = bool(found_tid is not None and any(tx_info.get(key) is not None for key in ("percent", "state", "name", "hash")))
    tx_value = "Found" if tx_found else ("Lookup failed" if tx_error else "Missing")
    if tx_found:
        parts = []
        if tx_info.get("state"):
            parts.append(str(tx_info.get("state")).title())
        if tx_info.get("percent") is not None:
            parts.append(f"{round(float(tx_info.get('percent') or 0), 1)}%")
        if tx_info.get("eta"):
            parts.append(f"{tx_info.get('eta')} remaining")
        tx_value = " · ".join(parts) or "Found"

    staging_check = _path_check("Staging path", snapshot.get("canonical_staging_dir") or snapshot.get("staging_dir"))
    final_check = _path_check("Library path", snapshot.get("final_destination_path"))
    download_check = _path_check("Transmission path", tx_info.get("download_dir") or snapshot.get("download_dir"))
    staging_ok = staging_check["status"] == "ok"
    final_ok = final_check["status"] == "ok"

    checks = [
        {
            "label": "Queue state",
            "status": "ok" if item.get("health_level") != "bad" else "bad",
            "value": item.get("ui_state_label") or item.get("status") or "Unknown",
            "detail": item.get("health_detail") or item.get("status_message") or "",
        },
        {
            "label": "Transmission",
            "status": "ok" if tx_found else ("warn" if snapshot.get("status") in _MOVED_STATUSES else "bad"),
            "value": tx_value,
            "detail": tx_error or (f"ID {found_tid}" if found_tid is not None else "No matching Transmission record"),
        },
        staging_check,
    ]
    if tx_info.get("download_dir") or snapshot.get("download_dir"):
        checks.append(download_check)
    if snapshot.get("final_destination_path"):
        checks.append(final_check)
    if item.get("transmission_cleanup_available"):
        checks.append({
            "label": "Cleanup",
            "status": "warn",
            "value": "Available",
            "detail": "Transmission can be cleaned without deleting library files.",
        })
    elif item.get("transmission_cleaned_at"):
        checks.append({
            "label": "Cleanup",
            "status": "ok",
            "value": "Done",
            "detail": "The old Transmission record has already been removed.",
        })

    recommendation = _doctor_recommendation(item, tx_found, staging_ok, final_ok)
    severity = "bad" if any(c["status"] == "bad" for c in checks) else ("warn" if any(c["status"] == "warn" for c in checks) else "ok")
    if item.get("status") in {"queued", "downloading", "moving"}:
        severity = "info"
    return {
        "id": qid,
        "title": item.get("title") or item.get("display_title") or item.get("name") or "Torrent",
        "status": item.get("status"),
        "severity": severity,
        "summary": recommendation["reason"],
        "recommendation": recommendation,
        "checks": checks,
        "facts": [
            {"label": "Progress", "value": f"{round(float(item.get('progress') or 0), 1)}%"},
            {"label": "Suggested action", "value": recommendation["label"]},
            {"label": "Action will", "value": recommendation["description"]},
        ],
        "path": item.get("final_destination_path") or item.get("canonical_staging_dir") or item.get("staging_dir") or item.get("download_dir") or "",
        "queue_item": item,
        "transmission": {
            "id": found_tid,
            "found": tx_found,
            "state": tx_info.get("state"),
            "percent": tx_info.get("percent"),
            "download_dir": tx_info.get("download_dir"),
            "eta": tx_info.get("eta"),
        },
    }


async def cleanup_transmission(qid: str) -> str:
    """Remove a completed torrent from Transmission without deleting files."""
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return "not_found"
        if entry.get("status") not in _MOVED_STATUSES:
            return "invalid_status"
        tid = entry.get("transmission_id")
        if tid is None:
            entry.setdefault("transmission_cleaned_at", _now())
            entry["updated_at"] = _now()
            _append_timeline_event(entry, "cleanup", "Transmission cleaned", "No active Transmission record needed cleanup.", "ok")
            _remember_history_sync(entry)
            _save_sync()
            return "noop"

    try:
        await transmission.remove(tid, delete_data=False)
    except Exception as e:
        logger.warning("Transmission cleanup %s failed for qid=%s: %s", tid, qid, e)
        return "failed"

    now = _now()
    async with _lock:
        entry = _queue.get(qid)
        if not entry:
            return "not_found"
        entry["transmission_id"] = None
        entry["transmission_cleaned_at"] = now
        entry["transmission_cleanup_status"] = "cleaned"
        entry["status_message"] = "Moved"
        entry["diagnostic"] = ""
        entry["error"] = None
        entry["updated_at"] = now
        _append_timeline_event(entry, "cleanup", "Transmission cleaned", "Old torrent record removed without deleting library files.", "ok")
        _remember_history_sync(entry)
        _save_sync()
    events.publish("queue.changed", {"source": "torrent", "id": qid, "status": "moved", "reason": "transmission_cleanup"})
    return "cleaned"


async def poll_once() -> None:
    """Run one Transmission polling pass for active torrent queue entries."""
    async with _lock:
        active = [(qid, entry.copy()) for qid, entry in _queue.items()
                  if entry.get("status") in _POLL_STATUSES and not entry.get("move_interrupted") and not is_user_paused(entry)]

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
                            _save_sync()

            if tid is None:
                found = _find_payload_root(entry)
                if found and (entry.get("progress") or 0) >= 100.0:
                    root, files = found
                    await _update(
                        qid, "ready", progress=100.0,
                        extra={
                            "staging_dir": str(root),
                            "canonical_staging_dir": str(root),
                            "payload_files": _relative_payloads(root, files),
                            "status_message": "Ready for review",
                            "diagnostic": "",
                            "error": None,
                        },
                    )
                    if entry.get("book_auto_import"):
                        try:
                            asyncio.create_task(_auto_book_dispatch(qid))
                        except Exception as e:
                            logger.warning("auto-book dispatch schedule failed qid=%s: %s", qid, e)
                elif (
                    entry.get("status") == "queued"
                    and _now() < int(
                        entry.get("startup_grace_until")
                        or (int(entry.get("created_at") or 0) + _STARTUP_GRACE_SECONDS)
                    )
                ):
                    await _update(
                        qid,
                        "queued",
                        progress=0.0,
                        extra={
                            "status_message": "Starting in Transmission",
                            "diagnostic": "Atrium is handing the magnet to Transmission.",
                            "error": None,
                        },
                    )
                elif entry.get("status") in {"queued", "downloading", "finalising", "stalled", "stopped", "paused", "staging_missing"}:
                    msg = "Torrent is no longer in Transmission. Retry will add it again, or remove it if you cancelled it."
                    await _update(
                        qid,
                        "failed",
                        progress=0.0,
                        error=msg,
                        extra={
                            "transmission_id": None,
                            "status_message": "Torrent missing from Transmission",
                            "diagnostic": msg,
                            "eta": None,
                            "eta_seconds": None,
                            "rate_download_kib": None,
                            "rate_upload_kib": None,
                            "remaining_bytes": None,
                        },
                    )
                continue

            info = await transmission.get_info(tid)
            if not any(info.get(key) is not None for key in ("percent", "state", "name", "hash")):
                replacement_tid = None
                if entry.get("info_hash"):
                    replacement_tid = await transmission.find_id_by_hash(entry["info_hash"])
                if replacement_tid is not None and replacement_tid != tid:
                    async with _lock:
                        if qid in _queue:
                            _queue[qid]["transmission_id"] = replacement_tid
                            _save_sync()
                    tid = replacement_tid
                    info = await transmission.get_info(tid)
                else:
                    msg = "Torrent is no longer in Transmission. Retry will add it again, or remove it if you cancelled it."
                    await _update(
                        qid,
                        "failed",
                        progress=0.0,
                        error=msg,
                        extra={
                            "transmission_id": None,
                            "status_message": "Torrent missing from Transmission",
                            "diagnostic": msg,
                            "eta": None,
                            "eta_seconds": None,
                            "rate_download_kib": None,
                            "rate_upload_kib": None,
                            "remaining_bytes": None,
                        },
                    )
                    continue
            state = (info.get("state") or "").lower()
            pct = info.get("percent")

            new_status = entry["status"]
            update_progress = pct
            extra = {
                "rate_download_kib": info.get("rate_download_kib"),
                "rate_upload_kib": info.get("rate_upload_kib"),
                "eta": _clean_eta(info.get("eta"), pct),
                "eta_seconds": info.get("eta_seconds"),
                "size_bytes": info.get("size_bytes"),
                "downloaded_bytes": info.get("downloaded_bytes"),
                "remaining_bytes": info.get("remaining_bytes"),
                "transmission_state": state,
                "download_dir": info.get("download_dir") or entry.get("download_dir") or "",
                "transmission_name": info.get("name") or entry.get("transmission_name") or "",
                "transmission_hash": info.get("hash") or entry.get("transmission_hash") or entry.get("info_hash") or "",
            }

            metadata_unavailable = (
                (pct is None or pct <= 0.0)
                and info.get("size_bytes") is None
                and info.get("downloaded_bytes") is None
                and state in {"", "idle", "stopped"}
            )

            if metadata_unavailable:
                now = _now()
                metadata_started = int(entry.get("metadata_wait_started_at") or now)
                if now - metadata_started >= 90 and await _switch_to_fallback(qid, entry, tid):
                    continue
                if now - metadata_started >= 300:
                    try:
                        await transmission.stop(tid)
                    except Exception:
                        pass
                    await _update(
                        qid,
                        "failed",
                        progress=0.0,
                        error="No reachable seeders supplied torrent metadata after five minutes.",
                        extra={
                            "source_unavailable": True,
                            "status_message": "Torrent source unavailable",
                            "diagnostic": "Atrium automatically started, reannounced, and tried every supplied alternate. Choose a different result instead of resuming this hash.",
                        },
                    )
                    continue
                last_recovery = int(entry.get("last_transfer_recovery_at") or 0)
                if now - last_recovery >= _TRANSFER_RECOVERY_COOLDOWN:
                    try:
                        await transmission.start(tid)
                        await transmission.reannounce(tid)
                        extra["last_transfer_recovery_at"] = now
                        extra["transfer_recovery_attempts"] = int(entry.get("transfer_recovery_attempts") or 0) + 1
                    except Exception as e:
                        logger.warning("Automatic metadata recovery failed for %s: %s", qid, e)
                new_status = "downloading"
                update_progress = 0.0
                extra["ready_missing_count"] = 0
                extra["ready_missing_first_seen_at"] = None
                extra["eta"] = None
                extra["eta_seconds"] = None
                extra["remaining_bytes"] = None
                extra["payload_files"] = []
                extra["metadata_wait_started_at"] = metadata_started
                extra["status_message"] = "Finding torrent metadata and seeded peers"
                extra["diagnostic"] = "Atrium is keeping this torrent started and periodically reannouncing it. If metadata remains unavailable, the source has no reachable seeders and another torrent is required."
                extra["error"] = None
            elif pct is not None and pct >= 100.0:
                found = _find_payload_root(entry, info)
                if found:
                    root, files = found
                    new_status = "ready"
                    extra.update({
                        "staging_dir": str(root),
                        "canonical_staging_dir": str(root),
                        "payload_files": _relative_payloads(root, files),
                        "ready_missing_count": 0,
                        "ready_missing_first_seen_at": None,
                        "status_message": "Ready for review",
                        "diagnostic": "",
                        "error": None,
                    })
                else:
                    missing_count = int(entry.get("ready_missing_count") or 0) + 1
                    last_log = int(entry.get("ready_missing_last_log_at") or 0)
                    now = _now()
                    if missing_count >= _READY_MISSING_GRACE_POLLS and (missing_count == _READY_MISSING_GRACE_POLLS or now - last_log >= _READY_MISSING_LOG_INTERVAL):
                        logger.warning(
                            "Torrent %s complete but payload files are still unavailable after grace period (dirs=%s tx_dir=%s tx_name=%s state=%s pct=%s attempt=%s)",
                            qid,
                            [str(p) for p in _candidate_dirs(entry, info)],
                            info.get("download_dir"),
                            info.get("name"),
                            state,
                            pct,
                            missing_count,
                        )
                        extra["ready_missing_last_log_at"] = now
                    extra["ready_missing_count"] = missing_count
                    extra["ready_missing_first_seen_at"] = entry.get("ready_missing_first_seen_at") or now
                    extra["eta"] = None
                    if missing_count >= _READY_MISSING_GRACE_POLLS:
                        new_status = "staging_missing"
                        msg = "Transmission reports 100%, but Atrium cannot see the media files. Recheck if the drive is mounted, or remove and retry if this just started."
                        extra["status_message"] = "Transmission reports complete, but files are missing."
                        extra["diagnostic"] = msg
                        extra["error"] = msg
                    else:
                        new_status = "finalising"
                        extra["status_message"] = "Transmission reports 100%. Checking for files..."
                        extra["diagnostic"] = ""
                        extra["error"] = None
            elif state == "stopped":
                now = _now()
                last_recovery = int(entry.get("last_transfer_recovery_at") or 0)
                if now - last_recovery >= _TRANSFER_RECOVERY_COOLDOWN:
                    try:
                        await transmission.start(tid)
                        await transmission.reannounce(tid)
                        extra["last_transfer_recovery_at"] = now
                        extra["transfer_recovery_attempts"] = int(entry.get("transfer_recovery_attempts") or 0) + 1
                    except Exception as e:
                        logger.warning("Automatic restart failed for %s: %s", qid, e)
                new_status = "downloading"
                extra["status_message"] = "Restarting automatically"
            elif _is_verifying_state(state):
                new_status = "downloading"
                extra["ready_missing_count"] = 0
                extra["ready_missing_first_seen_at"] = None
                extra["status_message"] = "Verifying local data"
                extra["diagnostic"] = ""
                extra["error"] = None
                extra["eta"] = None
            elif state == "downloading":
                new_status = "downloading"
                extra["ready_missing_count"] = 0
                extra["ready_missing_first_seen_at"] = None
                extra["status_message"] = ""
                extra["diagnostic"] = ""
                extra["error"] = None
            elif state == "idle" and (pct or 0) < 100.0:
                now = _now()
                previous_progress = float(entry.get("last_observed_progress") or 0)
                last_progress_at = int(entry.get("last_progress_at") or now)
                if (pct or 0) > previous_progress + 0.01:
                    previous_progress = float(pct or 0)
                    last_progress_at = now
                elif (pct or 0) < 100.0 and now - last_progress_at >= 300:
                    fallback_after = 300 if (pct or 0) < 5.0 else 900
                    if now - last_progress_at >= fallback_after and await _switch_to_fallback(qid, entry, tid):
                        continue
                    terminal_after = 900 if (pct or 0) < 5.0 else 3600
                    if now - last_progress_at >= terminal_after:
                        try:
                            await transmission.stop(tid)
                        except Exception:
                            pass
                        await _update(
                            qid,
                            "failed",
                            progress=pct,
                            error="No reachable peers made progress for fifteen minutes.",
                            extra={
                                "source_unavailable": True,
                                "status_message": "Torrent source unavailable",
                                "diagnostic": "Atrium reannounced and exhausted every supplied alternate. Choose a different release; Resume will not repair this swarm.",
                            },
                        )
                        continue
                last_recovery = int(entry.get("last_transfer_recovery_at") or 0)
                if now - last_recovery >= _TRANSFER_RECOVERY_COOLDOWN:
                    try:
                        await transmission.start(tid)
                        await transmission.reannounce(tid)
                        extra["last_transfer_recovery_at"] = now
                        extra["transfer_recovery_attempts"] = int(entry.get("transfer_recovery_attempts") or 0) + 1
                    except Exception as e:
                        logger.warning("Automatic peer recovery failed for %s: %s", qid, e)
                new_status = "downloading"
                extra["eta"] = None
                extra["last_observed_progress"] = previous_progress
                extra["last_progress_at"] = last_progress_at
                extra["ready_missing_count"] = 0
                extra["ready_missing_first_seen_at"] = None
                extra["status_message"] = "Waiting for peers"
                extra["diagnostic"] = ""
                extra["error"] = None

            await _update(qid, new_status, progress=update_progress, extra=extra)

            # Books-owned torrents use a safe ebook-only import path instead
            # of appearing in the movie/TV review workspace.
            if new_status == "ready" and entry.get("status") != "ready" and (
                entry.get("book_auto_import")
            ):
                try:
                    asyncio.create_task(_auto_book_dispatch(qid))
                except Exception as e:
                    logger.warning("auto-book dispatch schedule failed qid=%s: %s", qid, e)
        except Exception as e:
            logger.debug("Poll error for %s: %s", qid, e)


async def poll_loop() -> None:
    """Background loop that polls Transmission for active download status."""
    try:
        await transmission.configure_queue(download_queue_size=12, stalled_minutes=2)
    except Exception as e:
        logger.warning("Could not apply Transmission queue policy: %s", e)
    while True:
        try:
            await retry_engine_failures()
            await retry_failed_items()
            await poll_once()
            await dispatch_recovered_books()
        except Exception as e:
            logger.warning("poll_loop error: %s", e)

        await asyncio.sleep(_POLL_INTERVAL)


async def _auto_book_dispatch(qid: str) -> None:
    """Import a Books-owned ebook torrent and optionally deliver it.

    Every ebook file is moved into final_books_dir. Harmless cover/metadata
    sidecars are ignored, while any unknown payload type leaves the download
    ready for attention rather than risking a non-book library import.

    If an e-reader target was selected, each imported file is then delivered
    to the requesting user's Kindle and/or Kobo devices.
    SAFE-MODE: bails out unless the staging dir contains only known ebook
    extensions or harmless sidecars — avoids auto-moving video packs that ended up in the ebooks
    category by mistake. Always clears the auto-send flags when done so we
    never re-fire."""
    entry = _queue.get(qid)
    if not entry:
        return
    if not entry.get("book_auto_import") and not (entry.get("kindle_user_id") or ""):
        return
    jellyfin_id = (entry.get("kindle_user_id") or "").strip()

    # Late imports keep this module free of cross-package side effects.
    from app.auth import kindle_store, kobo_store
    from app.services import kindle as kindle_service
    from app.services.media import kobo_receiver

    kindle_requested = bool(entry.get("kindle_requested"))
    kobo_ids = [d for d in (entry.get("kobo_device_ids") or "").split(",") if d]

    try:
        staging_dir = Path(entry.get("staging_dir") or "")
        ebooks = _all_ebook_files(staging_dir) if staging_dir.exists() else []
        if not ebooks:
            logger.info("auto-book: staging is not a safe ebook payload — leaving qid=%s for attention", qid)
            await _update(qid, "ready", progress=100.0, extra={
                "status_message": "Book download needs attention",
                "diagnostic": "The torrent contains unsupported files, so Atrium did not import it automatically.",
            })
            return

        settings = get_settings()
        dest_dir = settings.final_books_dir
        dest_dir.mkdir(parents=True, exist_ok=True)
        await mark_moving(qid)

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
                logger.warning("auto-ereader: move failed src=%s: %s", src, e)

        if not moved_paths:
            logger.warning("auto-book: nothing moved qid=%s", qid)
            await _update(qid, "ready", progress=100.0, extra={
                "status_message": "Book import could not move any files",
                "diagnostic": "The ebook download completed, but its files could not be moved into Books.",
            })
            return

        await mark_moved(qid, str(dest_dir), [str(path) for path in moved_paths])

        from app.services.books import activity as book_activity
        initial_user = entry.get("requested_by") or "unknown"
        for path in moved_paths:
            for user in _requester_list(entry) or [initial_user]:
                book_activity.record(path.name, path.stem, "library_download", user, user)

        # ── Kindle delivery ──────────────────────────────────────────────
        if kindle_requested and jellyfin_id:
            linked_emails = kindle_store.get_emails(jellyfin_id)
            if not linked_emails:
                logger.info("auto-kindle: user %s no longer has Kindle linked qid=%s", jellyfin_id, qid)
            elif not kindle_service.is_configured():
                logger.warning("auto-kindle: SMTP not configured qid=%s", qid)
            else:
                selected = (entry.get("kindle_email") or "").strip().lower()
                if selected == "__all__":
                    kindle_emails = linked_emails
                elif selected and selected in linked_emails:
                    kindle_emails = [selected]
                else:
                    kindle_emails = [linked_emails[0]]
                sent_ok, sent_fail = 0, 0
                for path in moved_paths:
                    for kindle_email in kindle_emails:
                        try:
                            await kindle_service.send_book(kindle_email, path, path.stem)
                            sent_ok += 1
                        except Exception as e:
                            logger.warning("auto-kindle: send failed file=%s: %s", path.name, e)
                            sent_fail += 1
                logger.info("auto-kindle qid=%s moved=%d sent_ok=%d sent_fail=%d", qid, len(moved_paths), sent_ok, sent_fail)
                if sent_ok:
                    for path in moved_paths:
                        book_activity.record(path.name, path.stem, "kindle", initial_user, initial_user, target="Kindle delivery")

        # ── Kobo delivery (Send2Ereader browser receiver) ────────────────
        # Publish each moved ebook to the selected paired receivers. If the
        # receiver page is offline the transfer is held for its TTL so the
        # user can open it and download; we never silently drop the target.
        for dev_id in kobo_ids if jellyfin_id else []:
            dev = kobo_store.get_device(jellyfin_id, dev_id)
            if not dev:
                continue
            pub_ok, pub_off, pub_fail = 0, 0, 0
            for path in moved_paths:
                try:
                    await kobo_receiver.publish_to_device(
                        jellyfin_id, dev, path, path.stem, kepubify=bool(dev.get("kepubify")),
                    )
                    pub_ok += 1
                except kobo_receiver.KoboReceiverOffline:
                    pub_off += 1
                except Exception as e:
                    logger.warning("auto-kobo: publish failed file=%s dev=%s: %s", path.name, dev_id, type(e).__name__)
                    pub_fail += 1
            status = ("Ready on Kobo receiver" if pub_ok and not (pub_off or pub_fail)
                      else "Waiting for receiver" if pub_off and not pub_fail
                      else "Partially delivered" if pub_ok else "Failed")
            try:
                kobo_store.record_transfer(jellyfin_id, dev_id, status)
            except Exception:
                pass
            logger.info("auto-kobo qid=%s dev=%s ready=%d offline=%d fail=%d", qid, dev_id, pub_ok, pub_off, pub_fail)
            if pub_ok or pub_off:
                for path in moved_paths:
                    book_activity.record(path.name, path.stem, "kobo", initial_user, initial_user, target="Kobo delivery")
    finally:
        # Always clear so we never re-fire even if part of the flow failed.
        async with _lock:
            cur = _queue.get(qid)
            if cur:
                cur["kindle_user_id"] = ""
                cur["kindle_email"] = ""
                cur["kindle_requested"] = False
                cur["kobo_device_ids"] = ""
                cur["book_auto_import"] = False
                _save_sync()


async def deliver_approved_book_files(
    qid: str,
    moved_files: list[str],
    *,
    delivery_override: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Complete deferred Kindle/Kobo delivery after a user-approved Books move."""
    entry = _queue.get(qid)
    if not entry:
        return {"kindle_sent": 0, "kobo_ready": 0}
    delivery = delivery_override if delivery_override is not None else entry
    jellyfin_id = (delivery.get("kindle_user_id") or "").strip()
    kindle_requested = bool(delivery.get("kindle_requested"))
    kindle_email = (delivery.get("kindle_email") or "").strip()
    raw_kobo_ids = delivery.get("kobo_device_ids") or ""
    if isinstance(raw_kobo_ids, (list, tuple, set)):
        kobo_ids = [str(value) for value in raw_kobo_ids if value]
    else:
        kobo_ids = [value for value in str(raw_kobo_ids).split(",") if value]
    paths = [Path(value) for value in moved_files if Path(value).suffix.lower() in _EBOOK_EXTS and Path(value).is_file()]
    result = {"kindle_sent": 0, "kindle_failed": 0, "kobo_ready": 0, "kobo_waiting": 0, "kobo_failed": 0}

    from app.auth import kindle_store, kobo_store
    from app.services import kindle as kindle_service
    from app.services.media import kobo_receiver

    try:
        if kindle_requested and jellyfin_id and paths:
            linked_emails = kindle_store.get_emails(jellyfin_id)
            if linked_emails and kindle_service.is_configured():
                selected = kindle_email.lower()
                kindle_emails = linked_emails if selected == "__all__" else [selected if selected in linked_emails else linked_emails[0]]
                for path in paths:
                    for kindle_email in kindle_emails:
                        try:
                            await kindle_service.send_book(kindle_email, path, path.stem)
                            result["kindle_sent"] += 1
                        except Exception as exc:
                            logger.warning("approved-book Kindle send failed file=%s: %s", path.name, type(exc).__name__)
                            result["kindle_failed"] += 1

        for dev_id in kobo_ids if jellyfin_id else []:
            dev = kobo_store.get_device(jellyfin_id, dev_id)
            if not dev:
                continue
            device_ready = device_waiting = device_failed = 0
            for path in paths:
                try:
                    await kobo_receiver.publish_to_device(
                        jellyfin_id, dev, path, path.stem, kepubify=bool(dev.get("kepubify")),
                    )
                    result["kobo_ready"] += 1
                    device_ready += 1
                except kobo_receiver.KoboReceiverOffline:
                    result["kobo_waiting"] += 1
                    device_waiting += 1
                except Exception as exc:
                    logger.warning("approved-book Kobo delivery failed file=%s dev=%s: %s", path.name, dev_id, type(exc).__name__)
                    result["kobo_failed"] += 1
                    device_failed += 1
            status = ("Ready on Kobo receiver" if device_ready and not (device_waiting or device_failed)
                      else "Waiting for receiver" if device_waiting and not device_failed
                      else "Partially delivered" if device_ready else "Failed")
            try:
                kobo_store.record_transfer(jellyfin_id, dev_id, status)
            except Exception:
                pass
        return result
    finally:
        async with _lock:
            cur = _queue.get(qid)
            if cur:
                cur["kindle_user_id"] = ""
                cur["kindle_email"] = ""
                cur["kindle_requested"] = False
                cur["kobo_device_ids"] = ""
                cur["book_auto_import"] = False
                cur["book_delivery_result"] = result
                _save_sync()
