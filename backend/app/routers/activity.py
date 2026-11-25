from __future__ import annotations

import asyncio
import json
import shutil
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_admin, require_auth
from app.auth import kindle_store, kobo_store, navidrome_store, user_preferences
from app.config import get_settings
from app.services import activity, user_lists
from app.services import request_metrics
from app.services.media import jellyfin, navidrome
from app.services.media import audiobookshelf
from app.services.music import duplicates as music_duplicates
from app.services.music import queue as music_queue
from app.services.music import personal_library
from app.services.torrent import queue as torrent_queue

router = APIRouter()

# Alerts are based on queue state and duplicate-scan metadata. They are shared
# by the dashboard and the navigation badge, so coalesce concurrent requests
# rather than repeating the same file/queue work during login.
_ALERTS_TTL_SECONDS = 10.0
_ALERTS_COLD_WAIT_SECONDS = 0.25
_alerts_snapshot: list[dict[str, Any]] = []
_alerts_snapshot_at = 0.0
_alerts_refresh_task: asyncio.Task | None = None


def invalidate_alerts_cache() -> None:
    """Force the next dashboard/summary request to rebuild attention alerts."""
    global _alerts_snapshot_at, _alerts_refresh_task
    _alerts_snapshot_at = 0.0
    if _alerts_refresh_task is not None and _alerts_refresh_task.done():
        _alerts_refresh_task = None


def _owner(claims: dict[str, Any]) -> str:
    return user_lists.owner_key(claims)


def _ts(item: dict[str, Any]) -> float:
    for key in ("updated_at", "moved_at", "completed_at", "created_at", "ts"):
        try:
            value = float(item.get(key) or 0)
            if value:
                return value
        except Exception:
            pass
    return 0.0


def _queue_music_items() -> list[dict[str, Any]]:
    music_queue.ensure_dirs()
    dirs = music_queue._dirs()
    items: list[dict[str, Any]] = []
    for fp in sorted(dirs["status"].glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:80]:
        try:
            st = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        status = str(st.get("status") or "").upper()
        if status not in {"DONE", "FAILED", "RETRY_LATER", "IMPORTED"}:
            continue
        items.append(music_queue.to_item(st.get("request_id") or fp.stem, status, fp.stat().st_mtime, st))
    return items


def _timeline_from_queues() -> list[dict[str, Any]]:
    from app.routers import torrents as torrents_router  # torrents imports this module

    out: list[dict[str, Any]] = []
    for item in torrent_queue.all_items("all")[:120]:
        status = str(item.get("status") or "")
        qid = str(item.get("id") or "")
        title = item.get("title") or item.get("display_title") or item.get("name") or "Download"
        message = item.get("status_message") or f"Download {status}"
        severity = {"failed": "bad", "staging_missing": "warn", "moved": "ok"}.get(status, "info")
        if item.get("queue_group") == "ready" and status != "staging_missing":
            if torrents_router.awaiting_auto_move(qid):
                message = "Atrium is checking the download before adding it to your library."
            else:
                severity = "warn"
                message = torrents_router.auto_move_review_reason(qid) or message
        out.append({
            "id": f"torrent-{qid}",
            "ts": _ts(item),
            "kind": "torrent",
            "title": title,
            "message": message,
            "severity": severity,
            "meta": {"status": status, "category": item.get("category") or ""},
        })
    for item in _queue_music_items():
        status = str(item.get("status") or "")
        out.append({
            "id": f"music-{item.get('request_id')}",
            "ts": _ts(item),
            "kind": "music",
            "title": item.get("title") or item.get("sourceFilename") or "Music import",
            "message": item.get("message") or f"Music job {status}",
            "severity": "bad" if status in {"FAILED", "RETRY_LATER"} else "ok",
            "meta": {"status": status, "provider": item.get("providerDisplayName") or item.get("provider") or ""},
        })
    out.sort(key=lambda event: float(event.get("ts") or 0), reverse=True)
    return out


def _needs_review_items(owner: str | None = None, nav_user: str | None = None) -> list[dict[str, Any]]:
    """One row per thing a person has to act on; the badges count these."""
    from app.routers import torrents as torrents_router  # torrents imports this module

    items: list[dict[str, Any]] = []
    for item in torrent_queue.all_items("ready"):
        # Confident movie/TV downloads are moved by the server within a minute.
        if torrents_router.awaiting_auto_move(str(item.get("id") or "")):
            continue
        items.append({
            "id": f"torrent:{item.get('id')}",
            "source": "torrent",
            "title": item.get("title") or item.get("name") or "Torrent",
            "message": torrents_router.auto_move_review_reason(str(item.get("id") or ""))
            or item.get("status_message") or "Ready to review and move",
            "action": "review_torrent",
            "confidence": "needs_review",
            "item": item,
            "updated_at": _ts(item),
        })
    show_music = not owner or activity.notification_preferences(owner).get("failed_imports", True)
    for item in (_queue_music_items() if show_music else []):
        if item.get("archived") or (nav_user is not None and personal_library.enabled() and
                                     str(item.get("nav_user") or "").casefold() != nav_user.casefold()):
            continue
        status = str(item.get("status") or "").upper()
        if status in {"FAILED", "RETRY_LATER"} or str(item.get("beetsStatus") or "").lower() in {"failed", "repairing"}:
            items.append({
                "id": f"music:{item.get('request_id')}",
                "source": "music",
                "title": item.get("title") or item.get("sourceFilename") or "Music import",
                "message": item.get("message") or "Needs repair or retry",
                "action": "open_music_queue",
                "confidence": "repair",
                "item": item,
                "updated_at": _ts(item),
            })
    items.sort(key=lambda item: float(item.get("updated_at") or 0), reverse=True)
    if owner:
        items = [item for item in items if not activity.attention_is_dismissed(owner, item.get("id") or "")]
    return items[:80]


def _build_alerts_sync() -> list[dict[str, Any]]:
    settings = get_settings()
    alerts: list[dict[str, Any]] = []
    try:
        probe = next((p for p in (settings.media_root_dir, settings.final_music_dir, settings.staging_base_dir) if p and Path(p).exists()), None)
        if probe:
            du = shutil.disk_usage(str(probe))
            free_gb = du.free / 1e9
            used_pct = du.used / du.total * 100 if du.total else 0
            if free_gb < settings.min_free_gb or used_pct >= 90:
                alerts.append({
                    "id": "storage-low",
                    "severity": "bad",
                    "title": "NAS storage is getting full",
                    "message": f"{free_gb:.1f} GB free · {used_pct:.1f}% used",
                    "action": "Open Storage",
                    "target": "storage",
                })
    except Exception:
        alerts.append({"id": "storage-unavailable", "severity": "warn", "title": "Storage check unavailable", "message": "Atrium could not read the media mount.", "target": "storage"})

    # Torrents waiting for review and failed music imports are not alerts:
    # each one is already its own needs-review row, so an extra summary alert
    # made every badge count them twice.

    try:
        dupes = music_duplicates.duplicate_groups(10, cached_only=True)
        cache = music_duplicates.cache_info()
        if dupes:
            alerts.append({
                "id": "music-duplicates",
                "severity": "warn",
                "title": "Duplicate songs found",
                "message": f"{len(dupes)} duplicate group{'s' if len(dupes) != 1 else ''} in the latest scan",
                "target": "navidrome",
            })
        if cache.get("refreshing") and cache.get("refresh_started_at") and time.time() - float(cache["refresh_started_at"]) > 20 * 60:
            alerts.append({"id": "duplicate-scan-stuck", "severity": "warn", "title": "Duplicate scan may be stuck", "message": "The scan has been running for over 20 minutes.", "target": "navidrome"})
    except Exception:
        pass

    return alerts[:20]


async def _build_alerts() -> list[dict[str, Any]]:
    """Build storage/queue alerts without blocking the API event loop."""
    return await asyncio.to_thread(_build_alerts_sync)


async def _alerts() -> list[dict[str, Any]]:
    """Return a short-lived shared snapshot without serializing login bursts."""
    global _alerts_snapshot, _alerts_snapshot_at, _alerts_refresh_task
    now = time.monotonic()
    if _alerts_snapshot_at and now - _alerts_snapshot_at < _ALERTS_TTL_SECONDS:
        return _alerts_snapshot

    if _alerts_refresh_task is not None and _alerts_refresh_task.done():
        try:
            _alerts_snapshot = _alerts_refresh_task.result()
            _alerts_snapshot_at = time.monotonic()
        except Exception:
            pass
        _alerts_refresh_task = None
        if _alerts_snapshot_at:
            return _alerts_snapshot

    if _alerts_refresh_task is None:
        _alerts_refresh_task = asyncio.create_task(_build_alerts())
    # Alerts are supporting information. On a cold boot, an NFS disk-usage
    # probe can take several seconds; return the last snapshot (or an empty
    # one) immediately and let the shared task finish for the next request.
    if _alerts_snapshot:
        return _alerts_snapshot
    try:
        _alerts_snapshot = await asyncio.wait_for(asyncio.shield(_alerts_refresh_task), timeout=_ALERTS_COLD_WAIT_SECONDS)
        _alerts_snapshot_at = time.monotonic()
    except asyncio.TimeoutError:
        return _alerts_snapshot
    except Exception:
        # The dashboard is an enhancement; retain the last good snapshot when
        # a mount or optional integration is briefly unavailable.
        pass
    return _alerts_snapshot


def _filter_alerts_for_user(alerts: list[dict[str, Any]], owner: str) -> list[dict[str, Any]]:
    prefs = activity.notification_preferences(owner)
    out: list[dict[str, Any]] = []
    for alert in alerts:
        alert_id = str(alert.get("id") or "")
        if alert_id.startswith("storage-") and not prefs.get("nas_warnings", True):
            continue
        if alert_id.startswith("music-duplicates") or alert_id.startswith("duplicate-scan"):
            if not prefs.get("duplicate_scans", True):
                continue
        if activity.attention_is_dismissed(owner, f"alert:{alert_id}") or activity.attention_is_dismissed(owner, alert_id):
            continue
        out.append(alert)
    return out


async def _dashboard(claims: dict[str, Any]) -> dict[str, Any]:
    owner = _owner(claims)
    timeline = (_timeline_from_queues() + activity.recent_events(owner, 40))[:80]
    timeline.sort(key=lambda event: float(event.get("ts") or 0), reverse=True)
    alerts = _filter_alerts_for_user(await _alerts(), owner)
    needs_review = _needs_review_items(owner, str(claims.get("sub") or ""))
    try:
        continue_watching = await asyncio.wait_for(
            jellyfin.resume_items(str(claims.get("jellyfin_id") or ""), 6),
            timeout=0.8,
        )
    except Exception:
        continue_watching = []
    recent_downloads = [event for event in timeline if event.get("kind") in {"torrent", "music", "kindle", "kobo"}][:8]
    lists = _list_summaries(owner)
    return {
        "summary": {
            "alerts": len(alerts),
            "needs_review": len(needs_review),
            "ready_to_move": sum(item["source"] == "torrent" for item in needs_review),
            "music_attention": sum(item["source"] == "music" for item in needs_review),
            "active_downloads": len(torrent_queue.all_items("active")),
            "recent_downloads": len(recent_downloads),
        },
        # Keep the legacy key empty so an older client never mistakes another
        # Navidrome user's now-playing session for this user's resume history.
        "continue_listening": [],
        "continue_watching": continue_watching[:6],
        "continue_audiobooks": [],
        "recent_downloads": recent_downloads,
        "alerts": alerts,
        "needs_review": needs_review[:8],
        "lists": lists,
        "recommendation_shortcuts": _recommendation_shortcuts(lists),
        "setup_checklist": _setup_checklist(claims),
        "recommendation_preferences": activity.recommendation_preferences(owner),
        "notification_preferences": activity.notification_preferences(owner),
        "home_preferences": activity.home_preferences(owner),
    }


async def _summary(claims: dict[str, Any]) -> dict[str, Any]:
    """Fast navigation badge payload; intentionally avoids provider I/O."""
    owner = _owner(claims)
    alerts = _filter_alerts_for_user(await _alerts(), owner)
    needs_review = _needs_review_items(owner, str(claims.get("sub") or ""))
    return {"alerts": len(alerts), "alert_items": alerts, "needs_review": len(needs_review),
            "ready_to_move": sum(item["source"] == "torrent" for item in needs_review),
            "music_attention": sum(item["source"] == "music" for item in needs_review)}


def _list_summaries(owner: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    labels = {"torrents": "Watch lists", "books": "Book lists", "audiobooks": "Audiobook lists"}
    for kind in ("torrents", "books", "audiobooks"):
        try:
            lists = user_lists.list_lists(owner, kind)
        except Exception:
            lists = []
        total_items = sum(len(lst.get("items") or []) for lst in lists)
        if not lists and total_items == 0:
            continue
        latest = lists[0] if lists else {}
        out.append({
            "kind": kind,
            "title": labels[kind],
            "count": len(lists),
            "item_count": total_items,
            "latest_name": latest.get("name") or "",
            "target": kind,
        })
    return out


def _recommendation_shortcuts(lists: list[dict[str, Any]]) -> list[dict[str, Any]]:
    shortcuts = [
        {"id": "music", "title": "Music like songs you play", "message": "Use Music recommendations from a song or artist.", "target": "music"},
        {"id": "torrents", "title": "Movies and shows for your watchlists", "message": "Recommendations improve as you add items to lists.", "target": "torrents"},
        {"id": "books", "title": "Books from your saved lists", "message": "Use Goodreads imports and book lists as seeds.", "target": "books"},
        {"id": "audiobooks", "title": "Audiobooks from your saved lists", "message": "Find narrated versions and similar authors.", "target": "audiobooks"},
    ]
    if lists:
        saved = {row["kind"] for row in lists}
        shortcuts.sort(key=lambda item: 0 if item["id"] in saved else 1)
    return shortcuts


def _explain_torrent_item(item: dict[str, Any]) -> dict[str, Any]:
    status = str(item.get("status") or item.get("lifecycle_status") or "").lower()
    title = item.get("title") or item.get("name") or "Torrent"
    health_level = item.get("health_level") or ("bad" if status == "failed" else "warn")
    health_reason = item.get("health_reason") or item.get("ui_state_label") or status or "Working"
    health_detail = item.get("health_detail") or item.get("status_message") or "Atrium is waiting for the download/import state to change."
    action = item.get("suggested_action") or item.get("primary_action") or "open"
    action_label = item.get("suggested_action_label") or "Open Queue"
    if status in {"ready", "ready_for_review", "staging_missing"} or action in {"review", "recheck"}:
        filter_status = "review"
    elif status == "failed" or action == "retry":
        filter_status = "failed"
    elif status in {"moved", "completed", "done"}:
        filter_status = "done"
    else:
        filter_status = "active"
    return {
        "id": f"torrent:{item.get('id')}",
        "title": title,
        "stage": health_reason,
        "reason": health_detail,
        "severity": health_level,
        "visibility": item.get("visibility_label") or "",
        "primary_action": action_label,
        "suggested_action": action,
        "facts": item.get("diagnostic_facts") or [],
        "target": {"tab": "queue", "type": "torrent", "status": filter_status, "id": item.get("id")},
    }


def _explain_music_item(item: dict[str, Any]) -> dict[str, Any]:
    status = str(item.get("status") or "").upper()
    beets = str(item.get("beetsStatus") or "").lower()
    title = item.get("title") or item.get("sourceFilename") or item.get("request_id") or "Music import"
    if status in {"FAILED", "RETRY_LATER"} or beets == "failed":
        reason = item.get("message") or "The download completed, but metadata/import repair needs attention."
        action = "Repair"
        filter_status = "failed"
    elif beets == "repairing":
        reason = "Manual repair is running. Navidrome may still need to scan before the result appears."
        action = "View"
        filter_status = "active"
    else:
        reason = item.get("message") or "Atrium is still processing this music request."
        action = "Open Queue"
        filter_status = "active"
    return {
        "id": f"music:{item.get('request_id') or item.get('id')}",
        "title": title,
        "stage": "Music Import",
        "reason": reason,
        "primary_action": action,
        "target": {"tab": "queue", "type": "music", "status": filter_status, "text": title},
    }


def _all_queue_explanations() -> list[dict[str, Any]]:
    explanations: list[dict[str, Any]] = []
    for item in torrent_queue.all_items("all")[:150]:
        status = str(item.get("status") or item.get("lifecycle_status") or "").lower()
        level = str(item.get("health_level") or "").lower()
        action = str(item.get("suggested_action") or item.get("primary_action") or "").lower()
        if status in {"ready", "ready_for_review", "staging_missing", "failed", "stalled", "stopped", "finalising"} or level in {"warn", "bad"} or action in {"review", "recheck", "retry", "resume"}:
            explanations.append(_explain_torrent_item(item))
    for item in _queue_music_items():
        status = str(item.get("status") or "").upper()
        beets = str(item.get("beetsStatus") or "").lower()
        if status in {"FAILED", "RETRY_LATER"} or beets in {"failed", "repairing"}:
            explanations.append(_explain_music_item(item))
    return explanations[:80]


async def _cleanup_suggestions() -> list[dict[str, Any]]:
    suggestions: list[dict[str, Any]] = []
    try:
        dupes = music_duplicates.duplicate_groups(5, cached_only=True)
        if dupes:
            suggestions.append({
                "id": "duplicates",
                "title": "Duplicate songs can be cleaned up",
                "message": f"{len(dupes)} duplicate group{'s' if len(dupes) != 1 else ''} found in the latest scan.",
                "action": "Open duplicates",
                "target": {"tab": "settings", "section": "navidrome"},
            })
    except Exception:
        pass
    try:
        quarantine = music_duplicates.quarantine_items()
        if quarantine:
            suggestions.append({
                "id": "music-quarantine",
                "title": "Quarantined music is taking space",
                "message": f"{len(quarantine)} quarantined file{'s' if len(quarantine) != 1 else ''} can be reviewed or deleted.",
                "action": "Open quarantine",
                "target": {"tab": "settings", "section": "navidrome"},
            })
    except Exception:
        pass
    try:
        from app.routers import services as services_router
        cats = services_router._cached_storage_categories() or {}
        disk = cats.get("disk") or {}
        if disk.get("used_pct") and float(disk["used_pct"]) >= 85:
            suggestions.append({
                "id": "storage-pressure",
                "title": "Storage is getting tight",
                "message": f"{disk.get('used_pct')}% used. Review downloads, quarantine, and staging folders.",
                "action": "Open storage",
                "target": {"tab": "settings", "section": "storage"},
            })
        for cat in cats.get("categories") or []:
            if cat.get("id") == "downloads" and int(cat.get("size_bytes") or 0) > 10 * 1024**3:
                suggestions.append({
                    "id": "large-downloads",
                    "title": "Downloads/staging folder is large",
                    "message": f"{cat.get('name')} has {cat.get('files', 0)} files. Failed or reviewed jobs may be safe to clean.",
                    "action": "Open Files",
                    "target": {"tab": "files"},
                })
    except Exception:
        pass
    if not suggestions:
        suggestions.append({
            "id": "cleanup-ok",
            "title": "No cleanup suggestions right now",
            "message": "Storage, quarantine, and duplicate scans do not need action.",
            "action": "Refresh scans",
            "target": {"tab": "settings", "section": "admin"},
        })
    return suggestions[:10]


def _setup_checklist(claims: dict[str, Any]) -> list[dict[str, Any]]:
    settings = get_settings()
    jellyfin_id = claims.get("jellyfin_id") or ""
    username = claims.get("sub") or ""
    try:
        nav_linked = bool(jellyfin_id and navidrome_store.get_credentials(jellyfin_id))
    except Exception:
        nav_linked = False
    try:
        kindle_ready = bool(jellyfin_id and kindle_store.get_emails(jellyfin_id) and settings.kindle_sender_email)
    except Exception:
        kindle_ready = False
    try:
        kobo_ready = bool(jellyfin_id and kobo_store.list_devices(jellyfin_id))
    except Exception:
        kobo_ready = False
    checks = [
        {
            "id": "nas",
            "title": "NAS media folders",
            "done": any(Path(p).exists() for p in (settings.media_root_dir, settings.final_music_dir, settings.final_movies_dir)),
            "target": "storage",
        },
        {"id": "jellyfin", "title": "Jellyfin configured", "done": bool(settings.jellyfin_url and settings.jellyfin_api_key), "target": "health"},
        {"id": "navidrome", "title": "Navidrome configured", "done": bool(settings.navidrome_url), "target": "navidrome"},
        {"id": "audiobookshelf", "title": "Audiobookshelf configured", "done": bool(settings.audiobookshelf_url and settings.audiobookshelf_api_token), "target": "health"},
        {"id": "nav_link", "title": "Your Navidrome account linked", "done": nav_linked, "target": "navidrome"},
        {"id": "kindle", "title": "Kindle delivery ready", "done": kindle_ready, "target": "ereaders"},
        {"id": "kobo", "title": "Kobo receiver paired", "done": kobo_ready, "target": "ereaders"},
        {"id": "user_media", "title": "Media folder access", "done": user_preferences.can_browse_media_root(username, is_admin=claims.get("role") == "admin"), "target": "users"},
    ]
    return checks


async def _service_cards() -> list[dict[str, Any]]:
    from app.routers import services as services_router

    cards: list[dict[str, Any]] = []
    labels = {
        "transmission": ("Transmission", "Torrent downloads", "queue"),
        "jellyfin": ("Jellyfin", "Movies, shows, and auth", "health"),
        "navidrome": ("Navidrome", "Music streaming and scans", "navidrome"),
        "audiobookshelf": ("Audiobookshelf", "Audiobooks library", "health"),
        "immich": ("Immich", "Photos and videos", "health"),
    }
    try:
        response = await services_router.services_health(None)
        payload = json.loads(response.body.decode("utf-8"))
        services = payload.get("services") if isinstance(payload, dict) else {}
    except Exception:
        services = {}
    for key, (name, purpose, target) in labels.items():
        svc = services.get(key) if isinstance(services, dict) else {}
        ok = bool((svc or {}).get("ok"))
        err = (svc or {}).get("error") or ""
        status = (svc or {}).get("status")
        message = "Online" if ok else (str(err) if err else ("Not configured" if status is None else f"HTTP {status}"))
        cards.append({
            "id": key,
            "name": name,
            "purpose": purpose,
            "ok": ok,
            "status": status,
            "message": message,
            "target": target,
        })
    try:
        cats = services_router._cached_storage_categories() or {}
        disk = cats.get("disk") or {}
        if disk:
            cards.append({
                "id": "nas",
                "name": "NAS Storage",
                "purpose": "Media mount and free space",
                "ok": float(disk.get("used_pct") or 0) < 90,
                "status": None,
                "message": f"{disk.get('used_pct', 0)}% used",
                "target": "storage",
            })
        else:
            cards.append({
                "id": "nas",
                "name": "NAS Storage",
                "purpose": "Media mount and free space",
                "ok": False,
                "status": None,
                "message": "Storage scan pending",
                "target": "storage",
            })
    except Exception:
        pass
    return cards


@router.get("/dashboard")
async def dashboard(claims: dict = Depends(require_auth)):
    return JSONResponse(await _dashboard(claims))


@router.get("/summary")
async def summary(claims: dict = Depends(require_auth)):
    return JSONResponse(await _summary(claims))


@router.get("/performance")
async def performance(limit: int = 80, _: dict = Depends(require_admin)):
    return JSONResponse(request_metrics.summary(limit))


@router.get("/home-preferences")
async def home_preferences(claims: dict = Depends(require_auth)):
    return JSONResponse(activity.home_preferences(_owner(claims)))


@router.post("/home-preferences")
async def save_home_preferences(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    prefs = activity.save_home_preferences(_owner(claims), body if isinstance(body, dict) else {})
    activity.log_event(_owner(claims), "settings", "Home layout updated", "", "ok")
    return JSONResponse(prefs)


@router.get("/service-cards")
async def service_cards(_: dict = Depends(require_auth)):
    return JSONResponse({"items": await _service_cards()})


@router.get("/audit")
async def audit(limit: int = 120, _: dict = Depends(require_admin)):
    return JSONResponse({"items": activity.audit_events(limit=limit)})


@router.get("/timeline")
async def timeline(limit: int = 80, claims: dict = Depends(require_auth)):
    owner = _owner(claims)
    events = _timeline_from_queues() + activity.recent_events(owner, limit)
    events.sort(key=lambda event: float(event.get("ts") or 0), reverse=True)
    return JSONResponse({"events": events[: max(1, min(limit, 200))]})


@router.get("/alerts")
async def alerts(claims: dict = Depends(require_auth)):
    return JSONResponse({"alerts": _filter_alerts_for_user(await _alerts(), _owner(claims))})


@router.get("/needs-review")
async def needs_review(claims: dict = Depends(require_auth)):
    return JSONResponse({"items": _needs_review_items(_owner(claims), str(claims.get("sub") or ""))})


@router.get("/notifications")
async def notifications(limit: int = 60, claims: dict = Depends(require_auth)):
    return JSONResponse({"items": activity.notification_history(_owner(claims), limit=limit)})


@router.get("/cleanup-suggestions")
async def cleanup_suggestions(_: dict = Depends(require_auth)):
    return JSONResponse({"items": await _cleanup_suggestions()})


@router.get("/stuck")
async def stuck_items(_: dict = Depends(require_auth)):
    return JSONResponse({"items": _all_queue_explanations()})


@router.get("/stuck/{item_id:path}")
async def stuck_item(item_id: str, _: dict = Depends(require_auth)):
    item_id = item_id.strip()
    for item in _all_queue_explanations():
        if item.get("id") == item_id:
            return JSONResponse(item)
    raise HTTPException(status_code=404, detail="Queue item not found")


@router.post("/attention/dismiss")
async def dismiss_attention(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    attention_id = str((body or {}).get("id") or "").strip()
    if not attention_id:
        raise HTTPException(status_code=400, detail="Missing attention id")
    try:
        dismissed = activity.dismiss_attention(_owner(claims), attention_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    activity.log_event(_owner(claims), "attention", "Attention item dismissed", attention_id, "ok")
    return JSONResponse({"ok": True, **dismissed})


@router.get("/requests")
async def media_requests(include_done: bool = True, claims: dict = Depends(require_auth)):
    return JSONResponse({"items": activity.media_requests(_owner(claims), include_done=include_done)})


@router.get("/requests/summary")
async def media_requests_summary(claims: dict = Depends(require_auth)):
    return JSONResponse(activity.request_summary(_owner(claims)))


@router.post("/requests")
async def create_media_request(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    try:
        record = activity.create_media_request(_owner(claims), body if isinstance(body, dict) else {})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return JSONResponse(record)


@router.post("/requests/{request_id}/status")
async def update_media_request(request_id: str, req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    status = str((body or {}).get("status") or "").strip()
    try:
        record = activity.update_media_request(
            _owner(claims),
            request_id,
            status,
            is_admin=claims.get("role") == "admin",
            patch=body if isinstance(body, dict) else {},
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return JSONResponse(record)


@router.post("/requests/{request_id}/action")
async def action_media_request(request_id: str, req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    action = str((body or {}).get("action") or "").strip()
    try:
        record = activity.action_media_request(
            _owner(claims),
            request_id,
            action,
            is_admin=claims.get("role") == "admin",
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return JSONResponse(record)


@router.get("/recommendation-preferences")
async def recommendation_preferences(claims: dict = Depends(require_auth)):
    return JSONResponse(activity.recommendation_preferences(_owner(claims)))


@router.post("/recommendation-preferences")
async def save_recommendation_preferences(req: Request, claims: dict = Depends(require_auth)):
    body = await req.json()
    prefs = activity.save_recommendation_preferences(_owner(claims), body if isinstance(body, dict) else {})
    activity.log_event(_owner(claims), "recommendations", "Recommendation tuning updated", prefs.get("mode", ""), "ok")
    return JSONResponse(prefs)


@router.get("/notification-preferences")
async def notification_preferences(claims: dict = Depends(require_auth)):
    return JSONResponse(activity.notification_preferences(_owner(claims)))


@router.post("/notification-preferences")
async def save_notification_preferences(req: Request, claims: dict = Depends(require_auth)):
    body = await req.json()
    prefs = activity.save_notification_preferences(_owner(claims), body if isinstance(body, dict) else {})
    activity.log_event(_owner(claims), "settings", "Notification preferences updated", "", "ok")
    return JSONResponse(prefs)


@router.get("/schedules")
async def schedules(_: dict = Depends(require_auth)):
    return JSONResponse(activity.schedules())


@router.post("/schedules")
async def save_schedules(req: Request, claims: dict = Depends(require_admin)):
    body = await req.json()
    data = activity.save_schedules(body if isinstance(body, dict) else {})
    activity.log_event("system", "schedule", "Automation schedules updated", claims.get("sub") or "", "ok")
    return JSONResponse(data)


@router.post("/maintenance/run")
async def maintenance_run(req: Request, claims: dict = Depends(require_admin)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    action = str((body or {}).get("action") or "").strip()
    owner = _owner(claims)
    if action == "storage_scan":
        from app.routers import services as services_router
        await services_router._build_storage_categories()
        message = "Storage cache refreshed"
    elif action == "duplicate_scan":
        music_duplicates.start_background_scan()
        message = "Duplicate scan started"
    elif action == "recommendations_refresh":
        from app.services.books import recommendations as book_recs
        from app.routers import torrents as torrent_router
        book_recs._CACHE.clear()
        torrent_router._RECOMMENDATIONS_CACHE.clear()
        message = "Recommendation caches cleared"
    elif action == "navidrome_scan":
        ok = await navidrome.start_scan()
        message = "Navidrome scan started" if ok else "Navidrome scan did not start"
    elif action == "jellyfin_scan":
        ok = await jellyfin.refresh_library()
        message = "Jellyfin scan triggered" if ok else "Jellyfin scan did not start"
    elif action == "audiobookshelf_scan":
        result = await audiobookshelf.scan_library()
        message = "Audiobookshelf scan started" if result.get("ok") else result.get("error") or "Audiobookshelf scan failed"
    else:
        raise HTTPException(status_code=400, detail="Unknown maintenance action")
    activity.log_event(owner, "maintenance", message, action, "ok")
    return JSONResponse({"ok": True, "message": message, "action": action})


@router.get("/export")
async def export_settings(claims: dict = Depends(require_auth)):
    owner = _owner(claims)
    settings = get_settings()
    jellyfin_id = claims.get("jellyfin_id") or ""
    payload = {
        "exported_at": int(time.time()),
        "user": {
            "username": claims.get("sub") or "",
            "display_name": claims.get("display_name") or "",
            "role": claims.get("role") or "user",
        },
        "preferences": user_preferences.get_preferences(claims.get("sub") or ""),
        "recommendation_preferences": activity.recommendation_preferences(owner),
        "lists": {
            kind: user_lists.list_lists(owner, kind)
            for kind in ("torrents", "books", "audiobooks")
        },
        "ereaders": {
            "kindle_emails": kindle_store.get_emails(jellyfin_id) if jellyfin_id else [],
            "kobo_devices": kobo_store.list_devices(jellyfin_id) if jellyfin_id else [],
        },
        "navidrome": {
            "linked": bool(navidrome_store.get_credentials(jellyfin_id)) if jellyfin_id else False,
        },
        "app_metadata": {
            "media_root_dir": str(settings.media_root_dir),
            "final_movies_dir": str(settings.final_movies_dir),
            "final_tv_dir": str(settings.final_tv_dir),
            "final_music_dir": str(settings.final_music_dir),
            "final_audiobooks_dir": str(settings.final_audiobooks_dir),
            "final_books_dir": str(settings.final_books_dir),
            "jellyfin_url": settings.jellyfin_url,
            "navidrome_url": settings.navidrome_url,
            "audiobookshelf_url": settings.audiobookshelf_url,
            "immich_url": settings.immich_url,
        },
    }
    if claims.get("role") == "admin":
        payload["automation_schedules"] = activity.schedules()
    return JSONResponse(payload)


@router.post("/restore/preview")
async def restore_preview(req: Request, _: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON body") from exc
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Restore payload must be an object")
    return JSONResponse(activity.restore_preview(body))


@router.post("/restore/apply")
async def restore_apply(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON body") from exc
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Restore payload must be an object")
    try:
        result = activity.apply_restore(_owner(claims), claims.get("sub") or "", body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return JSONResponse(result)
