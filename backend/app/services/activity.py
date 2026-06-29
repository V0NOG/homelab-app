from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

from app.config import get_settings


DEFAULT_RECOMMENDATION_PREFS = {
    "mode": "popular_missing",
    "hide_seen": True,
    "genre_mood": "",
}

DEFAULT_NOTIFICATION_PREFS = {
    "browser_notifications": False,
    "downloads_complete": True,
    "failed_imports": True,
    "books_sent": True,
    "nas_warnings": True,
    "duplicate_scans": True,
}

REQUEST_KINDS = {"torrents", "books", "audiobooks", "music"}
REQUEST_ACTIONS = {
    "approve": "approved",
    "search": "searching",
    "queue": "queued",
    "download": "downloading",
    "ready": "ready",
    "done": "done",
    "reject": "rejected",
    "reopen": "requested",
}

REQUEST_STATUSES = {"requested", "approved", "searching", "queued", "downloading", "ready", "done", "rejected"}
REQUEST_STATUS_LABELS = {
    "requested": "Requested",
    "approved": "Approved",
    "searching": "Searching",
    "queued": "Queued",
    "downloading": "Downloading",
    "ready": "Ready",
    "done": "Done",
    "rejected": "Rejected",
}

DEFAULT_HOME_PREFS = {
    "continue": True,
    "recent": True,
    "services": True,
    "lists": True,
    "recommendations": True,
    "cleanup": True,
    "notifications": True,
    "requests": True,
}

DEFAULT_SCHEDULES = {
    "enabled": True,
    "storage_scan_hours": 24,
    "duplicate_scan_hours": 24,
    "recommendation_refresh_hours": 6,
    "navidrome_scan_hours": 24,
    "last_runs": {},
}


def _data_dir() -> Path:
    path = get_settings().app_user_data_dir / "activity"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _events_path() -> Path:
    return _data_dir() / "events.jsonl"


def _prefs_path(owner: str) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in str(owner or "unknown"))[:80] or "unknown"
    return get_settings().app_user_data_dir / "recommendation_preferences" / f"{safe}.json"


def _notification_prefs_path(owner: str) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in str(owner or "unknown"))[:80] or "unknown"
    return get_settings().app_user_data_dir / "notification_preferences" / f"{safe}.json"


def _home_prefs_path(owner: str) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in str(owner or "unknown"))[:80] or "unknown"
    return get_settings().app_user_data_dir / "home_preferences" / f"{safe}.json"


def _dismissed_path(owner: str) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in str(owner or "unknown"))[:80] or "unknown"
    return get_settings().app_user_data_dir / "activity_dismissed" / f"{safe}.json"


def _schedules_path() -> Path:
    return get_settings().app_user_data_dir / "settings" / "automation_schedules.json"


def _requests_path() -> Path:
    return _data_dir() / "media_requests.json"


def _safe_text(value: Any, limit: int = 240) -> str:
    return " ".join(str(value or "").strip().split())[:limit]


def log_event(owner: str, kind: str, title: str, message: str = "", severity: str = "info", meta: dict[str, Any] | None = None) -> None:
    event = {
        "id": f"evt-{int(time.time() * 1000)}",
        "ts": time.time(),
        "owner": _safe_text(owner, 100),
        "kind": _safe_text(kind, 60),
        "title": _safe_text(title, 180),
        "message": _safe_text(message, 300),
        "severity": severity if severity in {"info", "ok", "warn", "bad"} else "info",
        "meta": {k: _safe_text(v, 180) for k, v in (meta or {}).items() if v is not None},
    }
    try:
        fp = _events_path()
        with fp.open("a", encoding="utf-8") as f:
            f.write(json.dumps(event, sort_keys=True) + "\n")
        if fp.stat().st_size > 1024 * 1024:
            lines = fp.read_text(encoding="utf-8").splitlines()[-500:]
            fp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception:
        pass
    try:
        from app.services import events
        events.publish("activity.changed", {
            "id": event["id"],
            "owner": event["owner"],
            "kind": event["kind"],
            "severity": event["severity"],
            "title": event["title"],
        })
    except Exception:
        pass


def recent_events(owner: str, limit: int = 80) -> list[dict[str, Any]]:
    fp = _events_path()
    if not fp.exists():
        return []
    limit = max(1, min(limit, 300))
    events: list[dict[str, Any]] = []
    try:
        for line in fp.read_text(encoding="utf-8").splitlines()[-600:]:
            try:
                event = json.loads(line)
            except Exception:
                continue
            if not isinstance(event, dict):
                continue
            if event.get("owner") not in {"", owner, "system"}:
                continue
            events.append(event)
    except Exception:
        return []
    events.sort(key=lambda item: float(item.get("ts") or 0), reverse=True)
    return events[:limit]


def audit_events(limit: int = 120) -> list[dict[str, Any]]:
    fp = _events_path()
    if not fp.exists():
        return []
    limit = max(1, min(limit, 500))
    events: list[dict[str, Any]] = []
    try:
        for line in fp.read_text(encoding="utf-8").splitlines()[-1000:]:
            try:
                event = json.loads(line)
            except Exception:
                continue
            if isinstance(event, dict):
                events.append(event)
    except Exception:
        return []
    events.sort(key=lambda item: float(item.get("ts") or 0), reverse=True)
    return events[:limit]


def _read_json_file(path: Path, fallback: Any) -> Any:
    try:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return fallback


def _write_json_file(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)
    try:
        path.chmod(0o600)
    except Exception:
        pass


def notification_history(owner: str, limit: int = 60) -> list[dict[str, Any]]:
    interesting = {"torrent", "music", "kindle", "kobo", "duplicates", "maintenance", "schedule", "settings", "attention", "request"}
    events = [
        event for event in recent_events(owner, max(limit * 2, 80))
        if event.get("kind") in interesting or event.get("severity") in {"warn", "bad"}
    ]
    return events[: max(1, min(limit, 120))]


def home_preferences(owner: str) -> dict[str, bool]:
    prefs = dict(DEFAULT_HOME_PREFS)
    path = _home_prefs_path(owner)
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                for key in prefs:
                    if key in data:
                        prefs[key] = bool(data[key])
    except Exception:
        pass
    return prefs


def save_home_preferences(owner: str, body: dict[str, Any]) -> dict[str, bool]:
    prefs = home_preferences(owner)
    for key in prefs:
        if key in body:
            prefs[key] = bool(body[key])
    _write_json_file(_home_prefs_path(owner), prefs)
    return prefs


def media_requests(owner: str, *, include_done: bool = True, limit: int = 120) -> list[dict[str, Any]]:
    data = _read_json_file(_requests_path(), {"requests": []})
    rows = data.get("requests") if isinstance(data, dict) else []
    if not isinstance(rows, list):
        rows = []
    out = [_normalise_request(row) for row in rows if row.get("owner") == owner or row.get("visibility") == "admin"]
    if not include_done:
        out = [row for row in out if row.get("status") not in {"done", "rejected"}]
    out.sort(key=lambda row: float(row.get("updatedAt") or row.get("createdAt") or 0), reverse=True)
    return out[: max(1, min(limit, 300))]


def request_summary(owner: str) -> dict[str, Any]:
    rows = media_requests(owner, include_done=True, limit=300)
    counts = {
        "open": len([r for r in rows if r.get("status") not in {"done", "rejected"}]),
        "in_progress": len([r for r in rows if r.get("status") in {"approved", "searching", "queued", "downloading", "ready"}]),
        "ready": len([r for r in rows if r.get("status") == "ready"]),
        "done": len([r for r in rows if r.get("status") == "done"]),
        "rejected": len([r for r in rows if r.get("status") == "rejected"]),
        "total": len(rows),
    }
    return {"counts": counts, "recent": rows[:6]}


def _request_stage(status: str) -> str:
    if status in {"done"}:
        return "done"
    if status in {"rejected"}:
        return "rejected"
    if status in {"approved", "searching", "queued", "downloading", "ready"}:
        return "in_progress"
    return "open"


def _normalise_request(row: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    status = _safe_text(row.get("status") or "requested", 24)
    if status not in REQUEST_STATUSES:
        status = "requested"
    record = dict(row)
    record.setdefault("id", f"req-{int(now * 1000)}")
    record["owner"] = _safe_text(record.get("owner"), 100)
    record["kind"] = _safe_text(record.get("kind"), 24) if _safe_text(record.get("kind"), 24) in REQUEST_KINDS else "torrents"
    record["title"] = _safe_text(record.get("title"), 180)
    record["artist"] = _safe_text(record.get("artist") or record.get("author"), 120)
    record["notes"] = _safe_text(record.get("notes"), 600)
    record["status"] = status
    record["statusLabel"] = REQUEST_STATUS_LABELS.get(status, status.title())
    record["stage"] = _request_stage(status)
    record["requestedBy"] = record.get("requestedBy") or record["owner"]
    record.setdefault("sourceUrl", "")
    record.setdefault("queueItemId", "")
    record.setdefault("queueKind", "")
    record.setdefault("finalTitle", "")
    record.setdefault("finalPath", "")
    record.setdefault("createdAt", now)
    record.setdefault("updatedAt", record["createdAt"])
    history = record.get("history")
    record["history"] = history if isinstance(history, list) else []
    return record


def _request_event(status: str, actor: str, message: str = "") -> dict[str, Any]:
    return {
        "status": status,
        "label": REQUEST_STATUS_LABELS.get(status, status.title()),
        "actor": _safe_text(actor, 100),
        "message": _safe_text(message, 240),
        "ts": time.time(),
    }


def create_media_request(owner: str, body: dict[str, Any]) -> dict[str, Any]:
    kind = _safe_text(body.get("kind"), 24)
    if kind not in REQUEST_KINDS:
        raise ValueError("Unsupported request type")
    title = _safe_text(body.get("title"), 180)
    if not title:
        raise ValueError("Title is required")
    artist = _safe_text(body.get("artist") or body.get("author"), 120)
    notes = _safe_text(body.get("notes"), 360)
    now = time.time()
    req_id = f"req-{int(now * 1000)}"
    record = {
        "id": req_id,
        "owner": _safe_text(owner, 100),
        "requestedBy": _safe_text(owner, 100),
        "kind": kind,
        "title": title,
        "artist": artist,
        "notes": notes,
        "status": "requested",
        "sourceUrl": _safe_text(body.get("sourceUrl") or body.get("source_url"), 300),
        "queueItemId": "",
        "queueKind": "",
        "finalTitle": "",
        "finalPath": "",
        "createdAt": now,
        "updatedAt": now,
        "history": [_request_event("requested", owner, "Request created")],
    }
    data = _read_json_file(_requests_path(), {"requests": []})
    if not isinstance(data, dict) or not isinstance(data.get("requests"), list):
        data = {"requests": []}
    data["requests"].append(record)
    _write_json_file(_requests_path(), data)
    log_event(owner, "request", f"{title} requested", kind, "info")
    return _normalise_request(record)


def update_media_request(owner: str, request_id: str, status: str, *, is_admin: bool = False, patch: dict[str, Any] | None = None) -> dict[str, Any]:
    status = _safe_text(status, 24)
    if status not in REQUEST_STATUSES:
        raise ValueError("Unsupported request status")
    data = _read_json_file(_requests_path(), {"requests": []})
    rows = data.get("requests") if isinstance(data, dict) else []
    if not isinstance(rows, list):
        rows = []
    for row in rows:
        if row.get("id") != request_id:
            continue
        if row.get("owner") != owner and not is_admin:
            raise PermissionError("Request belongs to another user")
        row.update(_normalise_request(row))
        row["status"] = status
        if patch:
            for key, max_len in {
                "notes": 600,
                "sourceUrl": 300,
                "queueItemId": 120,
                "queueKind": 40,
                "finalTitle": 180,
                "finalPath": 300,
            }.items():
                if key in patch:
                    row[key] = _safe_text(patch.get(key), max_len)
        row["updatedAt"] = time.time()
        history = row.get("history") if isinstance(row.get("history"), list) else []
        history.append(_request_event(status, owner, patch.get("message", "") if patch else ""))
        row["history"] = history[-30:]
        _write_json_file(_requests_path(), {"requests": rows})
        log_event(row.get("owner") or owner, "request", f"Request marked {status}", row.get("title") or request_id, "ok")
        return _normalise_request(row)
    raise FileNotFoundError("Request not found")


def action_media_request(owner: str, request_id: str, action: str, *, is_admin: bool = False) -> dict[str, Any]:
    action = _safe_text(action, 24)
    status = REQUEST_ACTIONS.get(action)
    if not status:
        raise ValueError("Unsupported request action")
    record = update_media_request(owner, request_id, status, is_admin=is_admin)
    log_event(record.get("owner") or owner, "request", f"Request {action}", record.get("title") or request_id, "ok")
    return record


def restore_preview(payload: dict[str, Any]) -> dict[str, Any]:
    supported = []
    warnings = []
    if isinstance(payload.get("recommendation_preferences"), dict):
        supported.append({"key": "recommendation_preferences", "label": "Recommendation tuning"})
    if isinstance(payload.get("preferences"), dict):
        supported.append({"key": "preferences", "label": "User preferences"})
    lists = payload.get("lists")
    if isinstance(lists, dict):
        total = 0
        for kind in ("torrents", "books", "audiobooks"):
            rows = lists.get(kind)
            if isinstance(rows, list):
                total += len(rows)
        supported.append({"key": "lists", "label": f"Lists ({total})"})
    if payload.get("ereaders"):
        warnings.append("E-reader devices are shown in exports but are not restored automatically.")
    if payload.get("app_metadata"):
        warnings.append("App paths and service URLs are metadata only. Secrets and service credentials are never restored here.")
    return {
        "ok": True,
        "supported": supported,
        "warnings": warnings,
        "can_apply": bool(supported),
    }


def apply_restore(owner: str, username: str, payload: dict[str, Any]) -> dict[str, Any]:
    from app.auth import user_preferences
    from app.services import user_lists

    preview = restore_preview(payload)
    if not preview["can_apply"]:
        raise ValueError("Nothing supported to restore")
    applied: list[str] = []
    if isinstance(payload.get("recommendation_preferences"), dict):
        save_recommendation_preferences(owner, payload["recommendation_preferences"])
        applied.append("recommendation_preferences")
    if username and isinstance(payload.get("preferences"), dict):
        user_preferences.update_preferences(username, payload["preferences"])
        applied.append("preferences")
    lists = payload.get("lists")
    if isinstance(lists, dict):
        for kind in ("torrents", "books", "audiobooks"):
            rows = lists.get(kind)
            if not isinstance(rows, list):
                continue
            for lst in rows[:100]:
                if not isinstance(lst, dict):
                    continue
                created = user_lists.create_list(owner, kind, _safe_text(lst.get("name"), 80) or "Restored")
                for item in (lst.get("items") or [])[:500]:
                    if isinstance(item, dict):
                        try:
                            user_lists.add_item(owner, kind, created["id"], item)
                        except Exception:
                            continue
        applied.append("lists")
    log_event(owner, "settings", "Backup restored", ", ".join(applied), "ok")
    return {"ok": True, "applied": applied, "preview": preview}


def recommendation_preferences(owner: str) -> dict[str, Any]:
    prefs = dict(DEFAULT_RECOMMENDATION_PREFS)
    path = _prefs_path(owner)
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                prefs.update({k: v for k, v in data.items() if k in prefs})
    except Exception:
        pass
    mode = str(prefs.get("mode") or "popular_missing")
    if mode not in {"rediscover", "popular_missing", "genre_mood"}:
        mode = "popular_missing"
    prefs["mode"] = mode
    prefs["hide_seen"] = bool(prefs.get("hide_seen", True))
    prefs["genre_mood"] = _safe_text(prefs.get("genre_mood") or "", 40)
    return prefs


def save_recommendation_preferences(owner: str, body: dict[str, Any]) -> dict[str, Any]:
    prefs = recommendation_preferences(owner)
    if "mode" in body:
        mode = str(body.get("mode") or "")
        if mode in {"rediscover", "popular_missing", "genre_mood"}:
            prefs["mode"] = mode
    if "hide_seen" in body:
        prefs["hide_seen"] = bool(body.get("hide_seen"))
    if "genre_mood" in body:
        prefs["genre_mood"] = _safe_text(body.get("genre_mood") or "", 40)
    path = _prefs_path(owner)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(prefs, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)
    return prefs


def notification_preferences(owner: str) -> dict[str, bool]:
    prefs = dict(DEFAULT_NOTIFICATION_PREFS)
    path = _notification_prefs_path(owner)
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                for key in prefs:
                    if key in data:
                        prefs[key] = bool(data[key])
    except Exception:
        pass
    return prefs


def save_notification_preferences(owner: str, body: dict[str, Any]) -> dict[str, bool]:
    prefs = notification_preferences(owner)
    for key in prefs:
        if key in body:
            prefs[key] = bool(body[key])
    path = _notification_prefs_path(owner)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(prefs, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)
    return prefs


def dismissed_attention(owner: str) -> dict[str, float]:
    path = _dismissed_path(owner)
    now = time.time()
    try:
        if not path.exists():
            return {}
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {}
        cleaned = {
            str(key): float(value)
            for key, value in data.items()
            if key and float(value or 0) > now
        }
        if cleaned != data:
            save_dismissed_attention(owner, cleaned)
        return cleaned
    except Exception:
        return {}


def save_dismissed_attention(owner: str, dismissed: dict[str, float]) -> None:
    path = _dismissed_path(owner)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(dismissed, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


def dismiss_attention(owner: str, attention_id: str, ttl_seconds: int = 7 * 24 * 3600) -> dict[str, Any]:
    attention_id = _safe_text(attention_id, 160)
    if not attention_id:
        raise ValueError("Missing attention id")
    dismissed = dismissed_attention(owner)
    dismissed[attention_id] = time.time() + max(3600, int(ttl_seconds or 0))
    save_dismissed_attention(owner, dismissed)
    return {"id": attention_id, "expires_at": dismissed[attention_id]}


def attention_is_dismissed(owner: str, attention_id: str) -> bool:
    if not attention_id:
        return False
    return attention_id in dismissed_attention(owner)


def schedules() -> dict[str, Any]:
    data = dict(DEFAULT_SCHEDULES)
    path = _schedules_path()
    try:
        if path.exists():
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                data.update(raw)
    except Exception:
        pass
    cleaned = dict(DEFAULT_SCHEDULES)
    cleaned["enabled"] = bool(data.get("enabled", True))
    for key in ("storage_scan_hours", "duplicate_scan_hours", "recommendation_refresh_hours", "navidrome_scan_hours"):
        try:
            cleaned[key] = max(1, min(24 * 14, int(data.get(key) or DEFAULT_SCHEDULES[key])))
        except Exception:
            cleaned[key] = DEFAULT_SCHEDULES[key]
    cleaned["last_runs"] = data.get("last_runs") if isinstance(data.get("last_runs"), dict) else {}
    return cleaned


def save_schedules(body: dict[str, Any]) -> dict[str, Any]:
    current = schedules()
    for key in ("enabled", "storage_scan_hours", "duplicate_scan_hours", "recommendation_refresh_hours", "navidrome_scan_hours"):
        if key in body:
            current[key] = body[key]
    current = {**schedules(), **current}
    path = _schedules_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(current, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)
    return schedules()


def _save_last_run(name: str) -> None:
    data = schedules()
    last = data.get("last_runs") if isinstance(data.get("last_runs"), dict) else {}
    last[name] = int(time.time())
    data["last_runs"] = last
    path = _schedules_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


async def run_due_schedules() -> None:
    data = schedules()
    if not data.get("enabled"):
        return
    now = time.time()
    last = data.get("last_runs") if isinstance(data.get("last_runs"), dict) else {}

    async def due(name: str, hours_key: str) -> bool:
        return now - float(last.get(name) or 0) >= int(data[hours_key]) * 3600

    if await due("duplicate_scan", "duplicate_scan_hours"):
        from app.services.music import duplicates
        duplicates.start_background_scan()
        _save_last_run("duplicate_scan")
        log_event("system", "schedule", "Duplicate scan started", "Scheduled duplicate scan", "info")

    if await due("storage_scan", "storage_scan_hours"):
        try:
            from app.routers import services as services_router
            await services_router._build_storage_categories()
        except Exception:
            pass
        _save_last_run("storage_scan")
        log_event("system", "schedule", "Storage cache refreshed", "Scheduled storage scan", "ok")

    if await due("recommendation_refresh", "recommendation_refresh_hours"):
        try:
            from app.services.books import recommendations as book_recs
            from app.routers import torrents as torrent_router
            book_recs._CACHE.clear()
            torrent_router._RECOMMENDATIONS_CACHE.clear()
        except Exception:
            pass
        _save_last_run("recommendation_refresh")
        log_event("system", "schedule", "Recommendation caches refreshed", "Scheduled cache refresh", "ok")

    if await due("navidrome_scan", "navidrome_scan_hours"):
        from app.services.media import navidrome
        ok = await navidrome.start_scan()
        _save_last_run("navidrome_scan")
        log_event("system", "schedule", "Navidrome scan started" if ok else "Navidrome scan failed to start", "", "ok" if ok else "warn")


async def automation_loop() -> None:
    while True:
        try:
            await run_due_schedules()
        except Exception:
            pass
        await asyncio.sleep(60)
