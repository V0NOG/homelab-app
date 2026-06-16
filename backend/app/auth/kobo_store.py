"""
Per-user paired Kobo device records (Send2Ereader-style browser receivers).

Persisted to: <app_user_data_dir>/<jellyfin_id>/kobo_devices.json
File contains: { "devices": [ { id, label, preferred_format, kepubify,
                 receiver_token, created_at, last_seen, last_transfer_at,
                 last_status } ] }

A "device" is a named Kobo whose built-in browser has paired with PiMedia.
`receiver_token` is a high-entropy persistent secret stored in the Kobo's
cookie so the receiver page reconnects without re-entering a pairing code.
It is NEVER returned by the API (scrubbed by _public).

A device belongs to exactly one Jellyfin user; ownership is enforced by the
per-user file path. The short pairing code lives only in kobo_receiver.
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
_LABELISH_RE = re.compile(r"^[A-Za-z0-9._@+'\- ]{1,80}$")
_FORMATS = {"epub", "kepub", "original"}
_SECRET_KEYS = {"receiver_token", "token", "secret"}


def _safe_id(jellyfin_id: str) -> str:
    jid = (jellyfin_id or "").strip()
    if not _SAFE_ID_RE.match(jid):
        raise ValueError(f"Invalid jellyfin_id: '{jid}'")
    return jid


def _path(jellyfin_id: str) -> Path:
    return get_settings().app_user_data_dir / _safe_id(jellyfin_id) / "kobo_devices.json"


def _now() -> int:
    return int(time.time())


def _read(jellyfin_id: str) -> list[dict[str, Any]]:
    path = _path(jellyfin_id)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    devices = data.get("devices")
    return devices if isinstance(devices, list) else []


def _write(jellyfin_id: str, devices: list[dict[str, Any]]) -> None:
    path = _path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"devices": devices}, indent=2, sort_keys=True), encoding="utf-8")
    path.chmod(0o600)


def _public(dev: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in dev.items() if k not in _SECRET_KEYS}


def _validate_label(label: str) -> str:
    label = " ".join((label or "").strip().split())[:80] or "Kobo"
    if not _LABELISH_RE.match(label):
        raise ValueError("Device name contains unsupported characters")
    return label


def list_devices(jellyfin_id: str) -> list[dict[str, Any]]:
    return [_public(d) for d in _read(jellyfin_id)]


def get_device(jellyfin_id: str, device_id: str) -> Optional[dict[str, Any]]:
    for d in _read(jellyfin_id):
        if d.get("id") == device_id:
            return _public(d)
    return None


def get_receiver_token(jellyfin_id: str, device_id: str) -> str:
    for d in _read(jellyfin_id):
        if d.get("id") == device_id:
            return d.get("receiver_token") or ""
    return ""


def add_device(jellyfin_id: str, label: str, preferred_format: str = "epub",
               kepubify: bool = False) -> dict[str, Any]:
    label = _validate_label(label)
    fmt = (preferred_format or "epub").strip().lower()
    if fmt not in _FORMATS:
        fmt = "epub"
    devices = _read(jellyfin_id)
    now = _now()
    record = {
        "id": secrets.token_hex(8),
        "label": label,
        "preferred_format": fmt,
        "kepubify": bool(kepubify) or fmt == "kepub",
        "receiver_token": secrets.token_urlsafe(32),
        "created_at": now,
        "last_seen": now,
        "last_transfer_at": None,
        "last_status": "Paired",
    }
    devices.append(record)
    _write(jellyfin_id, devices)
    return _public(record)


def update_device(jellyfin_id: str, device_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    devices = _read(jellyfin_id)
    for d in devices:
        if d.get("id") != device_id:
            continue
        if "label" in patch:
            d["label"] = _validate_label(patch["label"])
        if "preferred_format" in patch:
            fmt = (patch["preferred_format"] or "epub").strip().lower()
            d["preferred_format"] = fmt if fmt in _FORMATS else "epub"
        if "kepubify" in patch:
            d["kepubify"] = bool(patch["kepubify"])
        _write(jellyfin_id, devices)
        return _public(d)
    raise KeyError("Device not found")


def remove_device(jellyfin_id: str, device_id: str) -> bool:
    devices = _read(jellyfin_id)
    nxt = [d for d in devices if d.get("id") != device_id]
    if len(nxt) == len(devices):
        return False
    _write(jellyfin_id, nxt)
    return True


def touch_last_seen(jellyfin_id: str, device_id: str) -> None:
    devices = _read(jellyfin_id)
    for d in devices:
        if d.get("id") == device_id:
            d["last_seen"] = _now()
            _write(jellyfin_id, devices)
            return


def record_transfer(jellyfin_id: str, device_id: str, status: str) -> None:
    devices = _read(jellyfin_id)
    for d in devices:
        if d.get("id") == device_id:
            d["last_transfer_at"] = _now()
            d["last_status"] = (status or "")[:120]
            _write(jellyfin_id, devices)
            return


def find_device_by_token(receiver_token: str) -> Optional[tuple[str, dict[str, Any]]]:
    """Reverse-lookup a persistent receiver token across all users.

    Returns (jellyfin_id, public_device) or None. Used when a Kobo browser
    presents its remembered device cookie so its session reconnects without
    re-pairing. Scans per-user device files (few users on a homelab)."""
    token = (receiver_token or "").strip()
    if not token:
        return None
    base = get_settings().app_user_data_dir
    try:
        user_dirs = [p for p in base.iterdir() if p.is_dir()]
    except Exception:
        return None
    for user_dir in user_dirs:
        jid = user_dir.name
        if not _SAFE_ID_RE.match(jid):
            continue
        for d in _read(jid):
            if d.get("receiver_token") == token:
                return (jid, _public(d))
    return None
