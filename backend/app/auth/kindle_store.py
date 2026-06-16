"""
Per-user Kindle email storage.

Persisted to: <app_user_data_dir>/<jellyfin_id>/kindle.json
File contains: { "kindle_emails": [{ "email": str, "linked_at": float }] }

Legacy single-address files with { "kindle_email": str, "linked_at": float }
are migrated in memory and overwritten on the next link/unlink operation.

The SMTP sender (and credentials) are admin-configured via KINDLE_* env
vars — see config.py. Only the user's @kindle.com address lives here.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any, Optional

from app.auth import reading_destinations as rd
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
    return rd.normalize_kindle_email(addr)


def _read_data(jellyfin_id: str) -> dict[str, Any]:
    path = _cred_path(jellyfin_id)
    if not path.exists():
        return {"kindle_emails": []}
    data = json.loads(path.read_text(encoding="utf-8"))
    links = []
    if isinstance(data.get("kindle_emails"), list):
        for item in data["kindle_emails"]:
            if isinstance(item, str):
                email = normalize_email(item)
                linked_at = 0
            elif isinstance(item, dict):
                email = normalize_email(item.get("email") or item.get("kindle_email") or "")
                linked_at = item.get("linked_at") or 0
            else:
                email = None
                linked_at = 0
            if email:
                links.append({"email": email, "linked_at": float(linked_at or 0)})
    else:
        email = normalize_email(data.get("kindle_email") or "")
        if email:
            links.append({"email": email, "linked_at": float(data.get("linked_at") or 0)})

    deduped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for link in links:
        email = link["email"]
        if email in seen:
            continue
        seen.add(email)
        deduped.append(link)
    return {"kindle_emails": deduped}


def _write_data(jellyfin_id: str, links: list[dict[str, Any]]) -> None:
    path = _cred_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"kindle_emails": links}), encoding="utf-8")
    path.chmod(0o600)


def link(jellyfin_id: str, kindle_email: str) -> bool:
    """Validate the address shape and persist to disk."""
    addr = normalize_email(kindle_email)
    if not addr:
        return False
    if addr in get_emails(jellyfin_id):
        return True
    rd.add_destination(jellyfin_id, {
        "platform": "kindle",
        "delivery_method": "email",
        "destination_address": addr,
        "label": addr.split("@", 1)[0],
        "preferred_format": "epub",
        "enabled": True,
    })
    return True


def get_links(jellyfin_id: str) -> list[dict[str, Any]]:
    """Return linked Kindle accounts as stable JSON-safe dicts."""
    try:
        return rd.kindle_links(jellyfin_id)
    except Exception:
        return []


def get_emails(jellyfin_id: str) -> list[str]:
    return [link["email"] for link in get_links(jellyfin_id)]


def get_email(jellyfin_id: str) -> Optional[str]:
    """Return the user's first stored Kindle email or None."""
    emails = get_emails(jellyfin_id)
    return emails[0] if emails else None


def is_linked(jellyfin_id: str) -> bool:
    return get_email(jellyfin_id) is not None


def unlink(jellyfin_id: str, kindle_email: str = "") -> None:
    try:
        addr = normalize_email(kindle_email)
        links = rd.kindle_links(jellyfin_id)
        if addr:
            for link in links:
                if link["email"] == addr and link.get("id"):
                    rd.delete_destination(jellyfin_id, link["id"])
                    return
            return
        for link in links:
            if link.get("id"):
                rd.delete_destination(jellyfin_id, link["id"])
    except Exception:
        pass
