"""
Per-user Kindle email storage.

Persisted to: <app_user_data_dir>/<jellyfin_id>/kindle.json
File contains: { "kindle_email": str, "linked_at": float }

The SMTP sender (and credentials) are admin-configured via KINDLE_* env
vars — see config.py. Only the user's @kindle.com address lives here.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Optional

from app.config import get_settings

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9\-]{8,64}$")
# Amazon also accepts <name>@free.kindle.com (WiFi-only delivery).
_KINDLE_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@(?:free\.)?kindle\.com$", re.IGNORECASE)


def _safe_id(jellyfin_id: str) -> str:
    jid = (jellyfin_id or "").strip()
    if not _SAFE_ID_RE.match(jid):
        raise ValueError(f"Invalid jellyfin_id: '{jid}'")
    return jid


def _cred_path(jellyfin_id: str) -> Path:
    settings = get_settings()
    return settings.app_user_data_dir / _safe_id(jellyfin_id) / "kindle.json"


def normalize_email(addr: str) -> Optional[str]:
    addr = (addr or "").strip().lower()
    return addr if _KINDLE_EMAIL_RE.match(addr) else None


def link(jellyfin_id: str, kindle_email: str) -> bool:
    """Validate the address shape and persist to disk."""
    addr = normalize_email(kindle_email)
    if not addr:
        return False
    path = _cred_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"kindle_email": addr, "linked_at": time.time()}),
        encoding="utf-8",
    )
    path.chmod(0o600)
    return True


def get_email(jellyfin_id: str) -> Optional[str]:
    """Return the user's stored kindle email or None."""
    try:
        path = _cred_path(jellyfin_id)
        if not path.exists():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        return normalize_email(data.get("kindle_email") or "")
    except Exception:
        return None


def is_linked(jellyfin_id: str) -> bool:
    return get_email(jellyfin_id) is not None


def unlink(jellyfin_id: str) -> None:
    try:
        path = _cred_path(jellyfin_id)
        if path.exists():
            path.unlink()
    except Exception:
        pass
