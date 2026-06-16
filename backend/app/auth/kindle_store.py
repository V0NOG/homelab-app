"""
Per-user Kindle email storage (standalone — no Kobo/e-reader coupling).

Persisted to: <app_user_data_dir>/<jellyfin_id>/kindle.json
File contains: { "kindle_emails": [{ "email": str, "linked_at": float }] }

Legacy single-address files with { "kindle_email": str, "linked_at": float }
are migrated in memory and overwritten on the next link/unlink operation.

A one-time back-migration also imports any Kindle addresses that an earlier
"reading destinations" experiment stored in reading_destinations.json, so no
deployed Kindle address is lost when that abandoned model is removed.

The SMTP sender (and credentials) are admin-configured via KINDLE_* env
vars — see config.py. Only the user's @kindle.com address lives here.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any, Optional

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


def _legacy_rd_path(jellyfin_id: str) -> Path:
    settings = get_settings()
    return settings.app_user_data_dir / _safe_id(jellyfin_id) / "reading_destinations.json"


def normalize_email(addr: str) -> Optional[str]:
    addr = (addr or "").strip().lower()
    return addr if _KINDLE_EMAIL_RE.match(addr) else None


def _legacy_rd_kindle_links(jellyfin_id: str) -> list[dict[str, Any]]:
    """Read Kindle addresses out of an abandoned reading_destinations.json."""
    path = _legacy_rd_path(jellyfin_id)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    links: list[dict[str, Any]] = []
    for d in (data.get("destinations") or []):
        if not isinstance(d, dict) or d.get("platform") != "kindle":
            continue
        email = normalize_email(d.get("destination_address") or "")
        if email:
            links.append({"email": email, "linked_at": float(d.get("created_at") or 0)})
    return links


def _read_data(jellyfin_id: str) -> dict[str, Any]:
    path = _cred_path(jellyfin_id)
    links = []
    imported_legacy = False
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            data = {}
        imported_legacy = bool(data.get("reading_destinations_imported"))
        if isinstance(data.get("kindle_emails"), list):
            for item in data["kindle_emails"]:
                if isinstance(item, str):
                    email, linked_at = normalize_email(item), 0
                elif isinstance(item, dict):
                    email = normalize_email(item.get("email") or item.get("kindle_email") or "")
                    linked_at = item.get("linked_at") or 0
                else:
                    email, linked_at = None, 0
                if email:
                    links.append({"email": email, "linked_at": float(linked_at or 0)})
        else:
            email = normalize_email(data.get("kindle_email") or "")
            if email:
                links.append({"email": email, "linked_at": float(data.get("linked_at") or 0)})

    # One-time back-migration from the removed reading_destinations model.
    # Once kindle.json has been rewritten with the marker, do not re-import
    # removed addresses from the stale legacy file.
    if not imported_legacy:
        seen_pre = {l["email"] for l in links}
        for legacy in _legacy_rd_kindle_links(jellyfin_id):
            if legacy["email"] not in seen_pre:
                links.append(legacy)
                seen_pre.add(legacy["email"])

    deduped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for link in links:
        if link["email"] in seen:
            continue
        seen.add(link["email"])
        deduped.append(link)
    return {"kindle_emails": deduped}


def _write_data(jellyfin_id: str, links: list[dict[str, Any]]) -> None:
    path = _cred_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "kindle_emails": links,
        "reading_destinations_imported": True,
    }), encoding="utf-8")
    path.chmod(0o600)


def link(jellyfin_id: str, kindle_email: str) -> bool:
    """Validate the address shape and persist to disk."""
    addr = normalize_email(kindle_email)
    if not addr:
        return False
    data = _read_data(jellyfin_id)
    links = data["kindle_emails"]
    if not any(item["email"] == addr for item in links):
        links.append({"email": addr, "linked_at": time.time()})
    _write_data(jellyfin_id, links)
    return True


def get_links(jellyfin_id: str) -> list[dict[str, Any]]:
    """Return linked Kindle accounts as stable JSON-safe dicts."""
    try:
        return _read_data(jellyfin_id)["kindle_emails"]
    except Exception:
        return []


def get_emails(jellyfin_id: str) -> list[str]:
    return [item["email"] for item in get_links(jellyfin_id)]


def get_email(jellyfin_id: str) -> Optional[str]:
    """Return the user's first stored Kindle email or None."""
    emails = get_emails(jellyfin_id)
    return emails[0] if emails else None


def is_linked(jellyfin_id: str) -> bool:
    return get_email(jellyfin_id) is not None


def unlink(jellyfin_id: str, kindle_email: str = "") -> None:
    """Remove one address, or all addresses when kindle_email is blank."""
    try:
        addr = normalize_email(kindle_email)
        links = get_links(jellyfin_id)
        if addr:
            links = [item for item in links if item["email"] != addr]
        else:
            links = []
        _write_data(jellyfin_id, links)
    except Exception:
        pass
