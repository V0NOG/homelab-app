"""
Per-user reading destination storage.

Persisted to: <app_user_data_dir>/<jellyfin_id>/reading_destinations.json
Legacy Kindle files are migrated idempotently from kindle.json.
"""
from __future__ import annotations

import json
import re
import secrets
import time
from pathlib import Path
from typing import Any, Optional

from app.config import get_settings

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9\-]{8,64}$")
_KINDLE_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@(?:free\.)?kindle\.com$", re.IGNORECASE)
_USERNAMEISH_RE = re.compile(r"^[A-Za-z0-9._@+\- ]{1,128}$")
_PLATFORMS = {"kindle", "kobo"}
_METHODS = {
    "kindle": {"email"},
    "kobo": {"direct_download"},
}
_FORMATS = {
    "kindle": {"epub", "pdf", "mobi", "azw", "azw3", "original"},
    "kobo": {"epub", "kepub", "pdf", "original"},
}


def _safe_id(jellyfin_id: str) -> str:
    jid = (jellyfin_id or "").strip()
    if not _SAFE_ID_RE.match(jid):
        raise ValueError(f"Invalid jellyfin_id: '{jid}'")
    return jid


def _base_dir(jellyfin_id: str) -> Path:
    return get_settings().app_user_data_dir / _safe_id(jellyfin_id)


def _dest_path(jellyfin_id: str) -> Path:
    return _base_dir(jellyfin_id) / "reading_destinations.json"


def _legacy_kindle_path(jellyfin_id: str) -> Path:
    return _base_dir(jellyfin_id) / "kindle.json"


def normalize_kindle_email(addr: str) -> Optional[str]:
    addr = (addr or "").strip().lower()
    return addr if _KINDLE_EMAIL_RE.match(addr) else None


def _now() -> int:
    return int(time.time())


def _public(dest: dict[str, Any]) -> dict[str, Any]:
    clean = dict(dest)
    for key in ("secret", "token", "access_token", "refresh_token"):
        clean.pop(key, None)
    return clean


def _default_label(platform: str, value: str) -> str:
    if platform == "kindle":
        local = (value or "Kindle").split("@", 1)[0].replace(".", " ").replace("_", " ")
        return local.title() or "Kindle"
    return "Kobo"


def _read_raw(jellyfin_id: str) -> dict[str, Any]:
    path = _dest_path(jellyfin_id)
    if not path.exists():
        return {"destinations": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"destinations": []}
    if not isinstance(data.get("destinations"), list):
        return {"destinations": []}
    return data


def _legacy_kindle_links(jellyfin_id: str) -> list[dict[str, Any]]:
    path = _legacy_kindle_path(jellyfin_id)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    links: list[dict[str, Any]] = []
    if isinstance(data.get("kindle_emails"), list):
        items = data["kindle_emails"]
    else:
        items = [{"email": data.get("kindle_email"), "linked_at": data.get("linked_at")}]
    for item in items:
        if isinstance(item, str):
            email = normalize_kindle_email(item)
            linked_at = 0
            label = ""
        elif isinstance(item, dict):
            email = normalize_kindle_email(item.get("email") or item.get("kindle_email") or "")
            linked_at = item.get("linked_at") or item.get("created_at") or 0
            label = (item.get("label") or "").strip()
        else:
            email = None
            linked_at = 0
            label = ""
        if email:
            links.append({"email": email, "linked_at": float(linked_at or 0), "label": label})
    return links


def migrate(jellyfin_id: str) -> bool:
    """Import legacy Kindle links into the destination model once."""
    data = _read_raw(jellyfin_id)
    existing = {
        (d.get("platform"), d.get("delivery_method"), d.get("destination_address"))
        for d in data["destinations"]
    }
    changed = False
    for link in _legacy_kindle_links(jellyfin_id):
        key = ("kindle", "email", link["email"])
        if key in existing:
            continue
        ts = int(link.get("linked_at") or _now())
        data["destinations"].append({
            "id": secrets.token_hex(8),
            "platform": "kindle",
            "label": link.get("label") or _default_label("kindle", link["email"]),
            "delivery_method": "email",
            "destination_address": link["email"],
            "remote_path": "",
            "device_name": "",
            "enabled": True,
            "is_default": not any(d.get("is_default") for d in data["destinations"]),
            "preferred_format": "epub",
            "created_at": ts,
            "updated_at": ts,
            "last_delivery_status": "",
            "last_delivery_at": None,
        })
        existing.add(key)
        changed = True
    if changed:
        _write_raw(jellyfin_id, data["destinations"])
    return changed


def _write_raw(jellyfin_id: str, destinations: list[dict[str, Any]]) -> None:
    path = _dest_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"destinations": destinations}, indent=2, sort_keys=True), encoding="utf-8")
    path.chmod(0o600)


def _validate(dest: dict[str, Any], existing: list[dict[str, Any]], updating_id: str = "") -> dict[str, Any]:
    platform = (dest.get("platform") or "").strip().lower()
    if platform not in _PLATFORMS:
        raise ValueError("Unsupported reading platform")
    method = (dest.get("delivery_method") or ("email" if platform == "kindle" else "direct_download")).strip().lower()
    if method not in _METHODS[platform]:
        raise ValueError(f"Unsupported {platform} delivery method")
    label = " ".join((dest.get("label") or "").strip().split())[:80]
    address = (dest.get("destination_address") or "").strip()
    remote_path = (dest.get("remote_path") or "").strip()[:180]
    device_name = " ".join((dest.get("device_name") or "").strip().split())[:80]
    if platform == "kindle":
        address = normalize_kindle_email(address) or ""
        if not address:
            raise ValueError("Kindle destination must be an @kindle.com or @free.kindle.com address")
    elif method == "direct_download":
        address = ""
    fmt = (dest.get("preferred_format") or ("epub" if platform == "kobo" else "epub")).strip().lower()
    if fmt not in _FORMATS[platform]:
        raise ValueError(f"Unsupported {platform} format")
    if label and not _USERNAMEISH_RE.match(label):
        raise ValueError("Destination label contains unsupported characters")
    key = (platform, method, address, remote_path)
    for item in existing:
        if updating_id and item.get("id") == updating_id:
            continue
        if (item.get("platform"), item.get("delivery_method"), item.get("destination_address"), item.get("remote_path")) == key:
            raise ValueError("Destination already exists")
    now = _now()
    return {
        "platform": platform,
        "label": label or _default_label(platform, address or method),
        "delivery_method": method,
        "destination_address": address,
        "remote_path": remote_path,
        "device_name": device_name,
        "enabled": bool(dest.get("enabled", True)),
        "is_default": bool(dest.get("is_default", False)),
        "preferred_format": fmt,
        "updated_at": now,
    }


def list_destinations(jellyfin_id: str, include_disabled: bool = True) -> list[dict[str, Any]]:
    migrate(jellyfin_id)
    destinations = _read_raw(jellyfin_id)["destinations"]
    result = [d for d in destinations if include_disabled or d.get("enabled", True)]
    return [_public(d) for d in result]


def add_destination(jellyfin_id: str, dest: dict[str, Any]) -> dict[str, Any]:
    migrate(jellyfin_id)
    data = _read_raw(jellyfin_id)
    clean = _validate(dest, data["destinations"])
    now = _now()
    clean.update({
        "id": secrets.token_hex(8),
        "created_at": now,
        "last_delivery_status": "",
        "last_delivery_at": None,
    })
    if clean["is_default"] or not any(d.get("is_default") for d in data["destinations"]):
        for item in data["destinations"]:
            item["is_default"] = False
        clean["is_default"] = True
    data["destinations"].append(clean)
    _write_raw(jellyfin_id, data["destinations"])
    return _public(clean)


def update_destination(jellyfin_id: str, dest_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    migrate(jellyfin_id)
    data = _read_raw(jellyfin_id)
    for idx, item in enumerate(data["destinations"]):
        if item.get("id") != dest_id:
            continue
        merged = {**item, **patch}
        clean = {**item, **_validate(merged, data["destinations"], updating_id=dest_id)}
        if clean.get("is_default"):
            for other in data["destinations"]:
                other["is_default"] = False
        data["destinations"][idx] = clean
        _write_raw(jellyfin_id, data["destinations"])
        return _public(clean)
    raise KeyError("Destination not found")


def delete_destination(jellyfin_id: str, dest_id: str) -> bool:
    migrate(jellyfin_id)
    data = _read_raw(jellyfin_id)
    next_items = [d for d in data["destinations"] if d.get("id") != dest_id]
    if len(next_items) == len(data["destinations"]):
        return False
    if next_items and not any(d.get("is_default") for d in next_items):
        next_items[0]["is_default"] = True
    _write_raw(jellyfin_id, next_items)
    return True


def get_destination(jellyfin_id: str, dest_id: str) -> Optional[dict[str, Any]]:
    for dest in list_destinations(jellyfin_id, include_disabled=True):
        if dest.get("id") == dest_id:
            return dest
    return None


def record_delivery(jellyfin_id: str, dest_id: str, status: str) -> None:
    data = _read_raw(jellyfin_id)
    for item in data["destinations"]:
        if item.get("id") == dest_id:
            item["last_delivery_status"] = status[:200]
            item["last_delivery_at"] = _now()
            _write_raw(jellyfin_id, data["destinations"])
            return


def kindle_links(jellyfin_id: str) -> list[dict[str, Any]]:
    return [
        {"email": d["destination_address"], "label": d.get("label") or "", "linked_at": d.get("created_at") or 0, "id": d.get("id")}
        for d in list_destinations(jellyfin_id)
        if d.get("platform") == "kindle" and d.get("delivery_method") == "email" and d.get("enabled", True)
    ]
