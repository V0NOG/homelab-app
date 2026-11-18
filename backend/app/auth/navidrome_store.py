"""
Per-user Navidrome credential storage.

Persisted to: <app_user_data_dir>/<jellyfin_id>/navidrome.json
File contains: { "nav_user": str, "nav_pass": str, "linked_at": float }

Passwords are stored in plaintext — acceptable for a private homelab.
Validation uses the Subsonic ping endpoint before writing.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import time
import urllib.parse
from pathlib import Path
from typing import Optional, Tuple

import httpx

from app.config import get_settings

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9\-]{8,64}$")


def _safe_id(jellyfin_id: str) -> str:
    jid = (jellyfin_id or "").strip()
    if not _SAFE_ID_RE.match(jid):
        raise ValueError(f"Invalid jellyfin_id: '{jid}'")
    return jid


def _cred_path(jellyfin_id: str) -> Path:
    settings = get_settings()
    return settings.app_user_data_dir / _safe_id(jellyfin_id) / "navidrome.json"


def _subsonic_token(password: str, salt: str) -> str:
    return hashlib.md5((password + salt).encode()).hexdigest()


async def _ping(nav_user: str, nav_pass: str) -> bool:
    settings = get_settings()
    url = (settings.navidrome_url or "").rstrip("/")
    if not url:
        return True  # no server configured — trust caller

    salt = secrets.token_hex(8)
    token = _subsonic_token(nav_pass, salt)
    endpoint = (
        f"{url}/rest/ping.view"
        f"?u={urllib.parse.quote(nav_user)}&t={token}&s={salt}&v=1.16.1&c=homelab&f=json"
    )
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
            resp = await client.get(endpoint)
        return resp.json().get("subsonic-response", {}).get("status") == "ok"
    except Exception:
        return False


def linked_elsewhere(jellyfin_id: str, nav_user: str) -> bool:
    root = get_settings().app_user_data_dir
    return any(
        folder.name != jellyfin_id and (creds := get_credentials(folder.name)) and creds[0].casefold() == nav_user.casefold()
        for folder in root.iterdir()
        if folder.is_dir() and _SAFE_ID_RE.fullmatch(folder.name)
    ) if root.exists() else False


async def link(jellyfin_id: str, nav_user: str, nav_pass: str) -> bool:
    """Validate credentials against Navidrome, then persist to disk."""
    nav_user = (nav_user or "").strip()
    nav_pass = (nav_pass or "").strip()
    if not nav_user or not nav_pass:
        return False
    if not await _ping(nav_user, nav_pass):
        return False
    if getattr(get_settings(), "music_private_root", None) and linked_elsewhere(jellyfin_id, nav_user):
        raise ValueError("This Navidrome account is already linked to another Atrium user")
    path = _cred_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = path.with_suffix(".tmp")
    with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
        json.dump({"nav_user": nav_user, "nav_pass": nav_pass, "linked_at": time.time()}, file)
    pending.replace(path)
    return True


def get_credentials(jellyfin_id: str) -> Optional[Tuple[str, str]]:
    """Return (nav_user, nav_pass) or None if not linked."""
    try:
        path = _cred_path(jellyfin_id)
        if not path.exists():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        nav_user = (data.get("nav_user") or "").strip()
        nav_pass = (data.get("nav_pass") or "").strip()
        return (nav_user, nav_pass) if nav_user and nav_pass else None
    except Exception:
        return None


def credentials_for_user(nav_user: str) -> Optional[Tuple[str, str]]:
    if not nav_user:
        return None
    root = get_settings().app_user_data_dir
    if not root.is_dir():
        return None
    for folder in root.iterdir():
        if folder.is_dir() and _SAFE_ID_RE.fullmatch(folder.name):
            if (credentials := get_credentials(folder.name)) and credentials[0].casefold() == nav_user.casefold():
                return credentials
    return None


def is_linked(jellyfin_id: str) -> bool:
    try:
        return _cred_path(jellyfin_id).exists()
    except Exception:
        return False


def unlink(jellyfin_id: str) -> None:
    try:
        path = _cred_path(jellyfin_id)
        if path.exists():
            path.unlink()
    except Exception:
        pass
