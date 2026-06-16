"""
Per-user e-reader device storage (the backend model behind Settings → E-Readers).

Persisted to: <app_user_data_dir>/<jellyfin_id>/reading_destinations.json
Legacy Kindle files are migrated idempotently from kindle.json.

A "destination" is one Kindle or Kobo device a user can send books to:

  Kindle  → delivery_method "email"   (Send to Kindle, admin SMTP sender)
  Kobo    → delivery_method "dropbox" (real cloud-storage sideload) or
            "manual" (explicit fallback — NOT presented as Send to Kobo)

Secrets (Dropbox tokens) live encrypted in ereader_credentials, never here,
and are never returned to the frontend. One default per platform per user.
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
_LABELISH_RE = re.compile(r"^[A-Za-z0-9._@+'\- ]{1,80}$")
_PLATFORMS = {"kindle", "kobo"}
_METHODS = {
    "kindle": {"email"},
    "kobo": {"dropbox", "manual"},
}
# Formats we can actually produce/deliver. KEPUB is intentionally absent —
# there is no real EPUB→KEPUB converter wired in, and we never fake one.
_FORMATS = {
    "kindle": {"epub", "pdf", "mobi", "azw", "azw3", "original"},
    "kobo": {"epub", "pdf", "original"},
}
_SECRET_KEYS = {"secret", "token", "access_token", "refresh_token", "verifier", "code_verifier"}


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


def _scrub(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _scrub(v) for k, v in value.items() if k.lower() not in _SECRET_KEYS}
    if isinstance(value, list):
        return [_scrub(v) for v in value]
    return value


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
    if isinstance(data.get("kindle_emails"), list):
        items = data["kindle_emails"]
    else:
        items = [{"email": data.get("kindle_email"), "linked_at": data.get("linked_at")}]
    links: list[dict[str, Any]] = []
    for item in items:
        if isinstance(item, str):
            email, linked_at, label = normalize_kindle_email(item), 0, ""
        elif isinstance(item, dict):
            email = normalize_kindle_email(item.get("email") or item.get("kindle_email") or "")
            linked_at = item.get("linked_at") or item.get("created_at") or 0
            label = (item.get("label") or "").strip()
        else:
            email, linked_at, label = None, 0, ""
        if email:
            links.append({"email": email, "linked_at": float(linked_at or 0), "label": label})
    return links


def _new_record(platform: str, method: str, **fields: Any) -> dict[str, Any]:
    now = _now()
    rec = {
        "id": secrets.token_hex(8),
        "platform": platform,
        "label": "",
        "delivery_method": method,
        "destination_address": "",
        "remote_path": "",
        "device_model": "",
        "provider": "dropbox" if platform == "kobo" and method == "dropbox" else "",
        "enabled": True,
        "is_default": False,
        "preferred_format": "epub",
        "created_at": now,
        "updated_at": now,
        "last_delivery_status": "",
        "last_delivery_at": None,
        "last_connection_error": "",
    }
    rec.update(fields)
    return rec


def migrate(jellyfin_id: str) -> bool:
    """Import legacy Kindle links and normalise stale Kobo records. Idempotent."""
    data = _read_raw(jellyfin_id)
    destinations = data["destinations"]
    changed = False

    existing = {
        (d.get("platform"), d.get("delivery_method"), d.get("destination_address"))
        for d in destinations
    }
    for link in _legacy_kindle_links(jellyfin_id):
        key = ("kindle", "email", link["email"])
        if key in existing:
            continue
        ts = int(link.get("linked_at") or _now())
        rec = _new_record(
            "kindle", "email",
            label=link.get("label") or _default_label("kindle", link["email"]),
            destination_address=link["email"],
            is_default=not any(d.get("platform") == "kindle" and d.get("is_default") for d in destinations),
            created_at=ts, updated_at=ts,
        )
        destinations.append(rec)
        existing.add(key)
        changed = True

    # Retire the old fake "direct_download" Kobo method to real Dropbox.
    for d in destinations:
        if d.get("platform") == "kobo" and d.get("delivery_method") == "direct_download":
            d["delivery_method"] = "dropbox"
            d["provider"] = "dropbox"
            d.setdefault("remote_path", "")
            changed = True

    if changed:
        _write_raw(jellyfin_id, destinations)
    return changed


def _write_raw(jellyfin_id: str, destinations: list[dict[str, Any]]) -> None:
    path = _dest_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"destinations": destinations}, indent=2, sort_keys=True), encoding="utf-8")
    path.chmod(0o600)


def _validate(dest: dict[str, Any], existing: list[dict[str, Any]], updating_id: str = "") -> dict[str, Any]:
    platform = (dest.get("platform") or "").strip().lower()
    if platform not in _PLATFORMS:
        raise ValueError("Unsupported e-reader platform")
    default_method = "email" if platform == "kindle" else "dropbox"
    method = (dest.get("delivery_method") or default_method).strip().lower()
    if method not in _METHODS[platform]:
        raise ValueError(f"Unsupported {platform} delivery method")
    label = " ".join((dest.get("label") or "").strip().split())[:80]
    address = (dest.get("destination_address") or "").strip()
    remote_path = (dest.get("remote_path") or "").strip()[:180]
    device_model = " ".join((dest.get("device_model") or dest.get("device_name") or "").strip().split())[:80]
    if platform == "kindle":
        address = normalize_kindle_email(address) or ""
        if not address:
            raise ValueError("Kindle destination must be an @kindle.com or @free.kindle.com address")
    else:
        address = ""
    fmt = (dest.get("preferred_format") or "epub").strip().lower()
    if fmt not in _FORMATS[platform]:
        raise ValueError(f"Unsupported {platform} format")
    if label and not _LABELISH_RE.match(label):
        raise ValueError("Device label contains unsupported characters")
    # Only Kindle addresses must be unique — a single @kindle.com address is one
    # device. Multiple Kobo devices may legitimately share a Dropbox folder but
    # use different accounts/tokens, so they are not deduped.
    if platform == "kindle":
        for item in existing:
            if updating_id and item.get("id") == updating_id:
                continue
            if item.get("platform") == "kindle" and item.get("destination_address") == address:
                raise ValueError("That Kindle address is already added")
    return {
        "platform": platform,
        "label": label or _default_label(platform, address or method),
        "delivery_method": method,
        "destination_address": address,
        "remote_path": remote_path,
        "device_model": device_model,
        "provider": "dropbox" if platform == "kobo" and method == "dropbox" else "",
        "enabled": bool(dest.get("enabled", True)),
        "is_default": bool(dest.get("is_default", False)),
        "preferred_format": fmt,
        "updated_at": _now(),
    }


def _apply_default(destinations: list[dict[str, Any]], record: dict[str, Any]) -> None:
    """Enforce exactly one default per platform. Mutates in place."""
    platform = record["platform"]
    same_platform = [d for d in destinations if d.get("platform") == platform and d is not record]
    if record.get("is_default") or not any(d.get("is_default") for d in same_platform):
        for d in same_platform:
            d["is_default"] = False
        record["is_default"] = True


def _enrich(jellyfin_id: str, dest: dict[str, Any]) -> dict[str, Any]:
    """Attach safe, derived connection info (no secrets)."""
    clean = _scrub(dest)
    if clean.get("platform") == "kobo" and clean.get("delivery_method") == "dropbox":
        try:
            from app.services.media import kobo_delivery
            meta = kobo_delivery.connection_meta(jellyfin_id, clean.get("id") or "")
        except Exception:
            meta = {"connected": False, "state": "disconnected", "account_name": ""}
        clean["connection_state"] = meta.get("state", "disconnected")
        clean["connected"] = bool(meta.get("connected"))
        clean["account_name"] = meta.get("account_name", "")
    elif clean.get("platform") == "kobo":
        clean["connection_state"] = "manual"
        clean["connected"] = True
        clean["account_name"] = ""
    else:
        clean["connection_state"] = "ready"
        clean["connected"] = True
    return clean


def list_destinations(jellyfin_id: str, include_disabled: bool = True) -> list[dict[str, Any]]:
    migrate(jellyfin_id)
    destinations = _read_raw(jellyfin_id)["destinations"]
    result = [d for d in destinations if include_disabled or d.get("enabled", True)]
    return [_enrich(jellyfin_id, d) for d in result]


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
        "last_connection_error": "",
    })
    data["destinations"].append(clean)
    _apply_default(data["destinations"], clean)
    _write_raw(jellyfin_id, data["destinations"])
    return _enrich(jellyfin_id, clean)


def update_destination(jellyfin_id: str, dest_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    migrate(jellyfin_id)
    data = _read_raw(jellyfin_id)
    for idx, item in enumerate(data["destinations"]):
        if item.get("id") != dest_id:
            continue
        merged = {**item, **patch}
        clean = {**item, **_validate(merged, data["destinations"], updating_id=dest_id)}
        data["destinations"][idx] = clean
        if clean.get("is_default"):
            _apply_default(data["destinations"], clean)
        _write_raw(jellyfin_id, data["destinations"])
        return _enrich(jellyfin_id, clean)
    raise KeyError("Destination not found")


def delete_destination(jellyfin_id: str, dest_id: str) -> bool:
    migrate(jellyfin_id)
    data = _read_raw(jellyfin_id)
    removed = next((d for d in data["destinations"] if d.get("id") == dest_id), None)
    if not removed:
        return False
    # Clean up any encrypted Kobo credentials tied to this device.
    if removed.get("platform") == "kobo" and removed.get("delivery_method") == "dropbox":
        try:
            from app.services.media import kobo_delivery
            kobo_delivery.disconnect(jellyfin_id, dest_id)
        except Exception:
            pass
    next_items = [d for d in data["destinations"] if d.get("id") != dest_id]
    if removed.get("is_default"):
        platform = removed.get("platform")
        same = [d for d in next_items if d.get("platform") == platform]
        if same and not any(d.get("is_default") for d in same):
            same[0]["is_default"] = True
    _write_raw(jellyfin_id, next_items)
    return True


def get_destination(jellyfin_id: str, dest_id: str) -> Optional[dict[str, Any]]:
    for dest in list_destinations(jellyfin_id, include_disabled=True):
        if dest.get("id") == dest_id:
            return dest
    return None


def get_raw_destination(jellyfin_id: str, dest_id: str) -> Optional[dict[str, Any]]:
    """Internal: the stored record (still no secrets are kept here)."""
    for dest in _read_raw(jellyfin_id)["destinations"]:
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


def record_connection(jellyfin_id: str, dest_id: str, error: str = "") -> None:
    data = _read_raw(jellyfin_id)
    for item in data["destinations"]:
        if item.get("id") == dest_id:
            item["last_connection_error"] = (error or "")[:200]
            item["updated_at"] = _now()
            _write_raw(jellyfin_id, data["destinations"])
            return


def kindle_links(jellyfin_id: str) -> list[dict[str, Any]]:
    return [
        {"email": d["destination_address"], "label": d.get("label") or "", "linked_at": d.get("created_at") or 0, "id": d.get("id")}
        for d in list_destinations(jellyfin_id)
        if d.get("platform") == "kindle" and d.get("delivery_method") == "email" and d.get("enabled", True)
    ]
