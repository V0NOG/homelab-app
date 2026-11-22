from __future__ import annotations

import json
import re
from pathlib import Path
from threading import Lock
from typing import Any

from app.config import get_settings

_write_lock = Lock()


def _safe_username(username: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", (username or "unknown").strip())[:64] or "unknown"


def _path(username: str) -> Path:
    return get_settings().app_user_data_dir / "user_preferences" / f"{_safe_username(username)}.json"


def get_preferences(username: str) -> dict[str, Any]:
    path = _path(username)
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def update_preferences(username: str, changes: dict[str, Any]) -> dict[str, Any]:
    with _write_lock:
        prefs = get_preferences(username)
        prefs.update(changes)
        path = _path(username)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(prefs, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(path)
        return prefs


def can_browse_media_root(username: str, *, is_admin: bool = False) -> bool:
    if is_admin:
        return True
    return bool(get_preferences(username).get("files_media_root_enabled", False))


def access_for(claims: dict) -> dict[str, bool]:
    admin = claims.get("role") == "admin"
    prefs = get_preferences(claims.get("sub") or "")
    return {
        "files_access": admin or bool(prefs.get("files_access_enabled", True)),
        "files_media_root": admin or bool(prefs.get("files_media_root_enabled", False)),
        "manage_series": admin or bool(prefs.get("manage_series_enabled", False)),
    }
