"""Shared, per-title Books library activity.

The Books folder is shared, while delivery accounts and offline browser copies
belong to individual users.  This ledger connects those user actions to the
specific library file without storing Kindle addresses or receiver tokens.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

from app.config import get_settings


_LOCK = threading.RLock()
_ACTIONS = {"library_download", "device_download", "kindle", "kobo", "library_remove"}


def _path(collection: str = "books") -> Path:
    return get_settings().app_user_data_dir / collection / "activity.json"


def _clean(value: Any, limit: int = 240) -> str:
    return " ".join(str(value or "").strip().split())[:limit]


def _normal_rel(value: Any) -> str:
    return str(value or "").replace("\\", "/").lstrip("/").casefold()[:1200]


def _normal_title(value: Any) -> str:
    title = Path(str(value or "")).stem.casefold()
    return " ".join("".join(ch if ch.isalnum() else " " for ch in title).split())[:300]


def _key(rel: str, title: str = "") -> str:
    identity = _normal_rel(rel) or f"title:{_normal_title(title)}"
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]


def _read(collection: str = "books") -> dict[str, Any]:
    fp = _path(collection)
    try:
        data = json.loads(fp.read_text(encoding="utf-8")) if fp.exists() else {}
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write(data: dict[str, Any], collection: str = "books") -> bool:
    try:
        fp = _path(collection)
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(fp)
        try:
            fp.chmod(0o600)
        except Exception:
            pass
        return True
    except Exception:
        # Ownership metadata must never make a successful import or delivery
        # fail when the optional user-data mount is briefly unavailable.
        return False


def _user(username: str, display_name: str = "") -> dict[str, str]:
    username = _clean(username, 100) or "unknown"
    return {"username": username, "display_name": _clean(display_name, 120) or username}


def record(
    rel: str,
    title: str,
    action: str,
    username: str,
    display_name: str = "",
    *,
    target: str = "",
    at: float | None = None,
    collection: str = "books",
) -> dict[str, Any]:
    if action not in _ACTIONS:
        raise ValueError("Unsupported book activity")
    rel_clean = str(rel or "").replace("\\", "/").lstrip("/")[:1200]
    title_clean = _clean(title, 240) or Path(rel_clean).stem or "Book"
    who = _user(username, display_name)
    now = float(at or time.time())
    with _LOCK:
        data = _read(collection)
        books = data.setdefault("books", {})
        key = _key(rel_clean, title_clean)
        row = books.setdefault(key, {
            "rel": rel_clean,
            "title": title_clean,
            "title_key": _normal_title(title_clean),
            "initial_download": None,
            "events": [],
        })
        row["rel"] = rel_clean or row.get("rel") or ""
        row["title"] = title_clean or row.get("title") or "Book"
        row["title_key"] = _normal_title(row["title"])
        if action == "library_download" and not row.get("initial_download"):
            row["initial_download"] = {**who, "at": now}
        event = {"action": action, "user": who, "at": now, "target": _clean(target, 120)}
        previous = (row.get("events") or [])[-1:]
        duplicate = bool(previous and previous[0].get("action") == action
                         and previous[0].get("user", {}).get("username") == who["username"]
                         and previous[0].get("target") == event["target"]
                         and now - float(previous[0].get("at") or 0) < 30)
        if not duplicate:
            row["events"] = (row.get("events") or [])[-199:] + [event]
        row["updated_at"] = now
        _write(data, collection)
        return summary(rel_clean, title_clean, data=data)


def _find(data: dict[str, Any], rel: str, title: str = "") -> dict[str, Any] | None:
    books = data.get("books") if isinstance(data, dict) else {}
    if not isinstance(books, dict):
        return None
    direct = books.get(_key(rel, title))
    if isinstance(direct, dict):
        return direct
    rel_key = _normal_rel(rel)
    title_key = _normal_title(title or rel)
    for row in books.values():
        if not isinstance(row, dict):
            continue
        if rel_key and _normal_rel(row.get("rel")) == rel_key:
            return row
        if title_key and row.get("title_key") == title_key:
            return row
    return None


def _users_for(events: list[dict[str, Any]], action: str) -> list[dict[str, str]]:
    seen: set[str] = set()
    users: list[dict[str, str]] = []
    for event in sorted(events, key=lambda item: float(item.get("at") or 0)):
        if event.get("action") != action:
            continue
        user = event.get("user") or {}
        key = str(user.get("username") or "").casefold()
        if not key or key in seen:
            continue
        seen.add(key)
        users.append(_user(user.get("username") or "", user.get("display_name") or ""))
    return users


def summary(rel: str, title: str = "", *, data: dict[str, Any] | None = None) -> dict[str, Any]:
    with _LOCK:
        row = _find(data if data is not None else _read(), rel, title)
        if not row:
            return {
                "tracked": False, "initial_download": None, "device_users": [],
                "kindle_users": [], "kobo_users": [], "events": [],
            }
        events = [event for event in row.get("events") or [] if isinstance(event, dict)]
        return {
            "tracked": True,
            "initial_download": row.get("initial_download"),
            "device_users": _users_for(events, "device_download"),
            "kindle_users": _users_for(events, "kindle"),
            "kobo_users": _users_for(events, "kobo"),
            "events": sorted(events, key=lambda item: float(item.get("at") or 0), reverse=True)[:24],
        }


def attach(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    with _LOCK:
        data = _read()
        return [
            {**item, "book_activity": summary(item.get("rel") or item.get("path") or "", item.get("title") or item.get("name") or item.get("filename") or "", data=data)}
            for item in items
        ]


def filter_for_user(items: list[dict[str, Any]], identities: list[Any]) -> list[dict[str, Any]]:
    """Keep only books downloaded or delivered by the signed-in user."""
    wanted = {_clean(value, 120).casefold() for value in identities if _clean(value, 120)}
    if not wanted:
        return []
    visible: list[dict[str, Any]] = []
    for item in attach(items):
        activity = item.get("book_activity") or {}
        latest_positive = 0.0
        latest_remove = 0.0
        initial = activity.get("initial_download")
        if isinstance(initial, dict) and any(
            str(initial.get(field) or "").strip().casefold() in wanted
            for field in ("username", "display_name")
        ):
            latest_positive = float(initial.get("at") or 0)
        for event in activity.get("events") or []:
            if not isinstance(event, dict) or not isinstance(event.get("user"), dict):
                continue
            user = event["user"]
            if not any(str(user.get(field) or "").strip().casefold() in wanted for field in ("username", "display_name")):
                continue
            at = float(event.get("at") or 0)
            if event.get("action") == "library_remove":
                latest_remove = max(latest_remove, at)
            else:
                latest_positive = max(latest_positive, at)
        if latest_positive > latest_remove:
            visible.append(item)
    return visible

def downloaded_paths(username: str, *, collection: str) -> set[str]:
    """Return the paths indexed for an individual library member."""
    if not username:
        return set()
    data = _read(collection)
    visible = set()
    for row in data.get("books", {}).values():
        people = [row.get("initial_download") or {}]
        people.extend(event.get("user") or {} for event in row.get("events", ())
                      if event.get("action") == "library_download")
        if row.get("rel") and any(str(user.get("username") or "").casefold() == username for user in people):
            visible.add(row["rel"])
    return visible


def exact_asset(identity: str, root: Path) -> Path | None:
    record = _read().get("assets", {}).get(identity)
    if not record or Path(record["name"]).name != record["name"]:
        return None
    candidate = root / record["name"]
    try:
        stat = candidate.stat()
        if (candidate.is_file() and candidate.resolve().parent == root.resolve()
                and stat.st_size == record["size"] and stat.st_mtime_ns == record["mtime_ns"]):
            return candidate
    except OSError:
        pass
    return None


def remember_asset(identity: str, path: Path) -> None:
    stat = path.stat()
    with _LOCK:
        data = _read()
        data.setdefault("assets", {})[identity] = {
            "name": path.name, "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
        }
        _write(data)
