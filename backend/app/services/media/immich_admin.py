from __future__ import annotations

import re
from typing import Any

import httpx

from app.config import get_settings


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _base_url() -> str:
    base = str(getattr(get_settings(), "immich_url", "") or "").rstrip("/")
    return base if base.endswith("/api") else f"{base}/api" if base else ""


def _api_key() -> str:
    return str(getattr(get_settings(), "immich_api_key", "") or "").strip()


def configured() -> bool:
    return bool(_base_url() and _api_key())


def capabilities() -> dict[str, Any]:
    available = configured()
    return {
        "supported": available,
        "configured": available,
        "list": available,
        "create": available,
        "password": available,
        # Immich has no non-destructive administrator disable operation.
        "disable": False,
        # Deliberately kept separate: deleting an Immich user can remove photos.
        "delete": False,
    }


def email_for_username(username: str, requested: str = "") -> str:
    requested = str(requested or "").strip().lower()
    if requested:
        if not _EMAIL_RE.match(requested):
            raise ValueError("Immich email address is invalid")
        return requested
    domain = str(getattr(get_settings(), "immich_email_domain", "") or "pimedia.local").strip().lower()
    if not domain or "@" in domain or any(ch.isspace() for ch in domain):
        raise ValueError("IMMICH_EMAIL_DOMAIN is invalid")
    return f"{str(username or '').strip().lower()}@{domain}"


async def _request(method: str, path: str, json: dict[str, Any] | None = None) -> Any:
    if not configured():
        raise RuntimeError("Immich user management is not configured")
    timeout = float(getattr(get_settings(), "immich_admin_timeout_seconds", 10.0) or 10.0)
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        response = await client.request(
            method,
            f"{_base_url()}{path}",
            headers={"x-api-key": _api_key()},
            json=json,
        )
    if response.status_code >= 400:
        try:
            payload = response.json()
            detail = payload.get("message") or payload.get("error")
            if isinstance(detail, list):
                detail = "; ".join(str(item) for item in detail)
        except Exception:
            detail = ""
        raise RuntimeError(str(detail or f"Immich returned HTTP {response.status_code}"))
    if response.status_code == 204 or not response.content:
        return {}
    return response.json()


async def list_users() -> list[dict[str, Any]]:
    data = await _request("GET", "/admin/users")
    return data if isinstance(data, list) else []


async def create_user(
    username: str,
    password: str,
    *,
    email: str = "",
    is_admin: bool = False,
) -> dict[str, Any]:
    return await _request("POST", "/admin/users", {
        "email": email_for_username(username, email),
        "name": str(username or "").strip().lower(),
        "password": password,
        "isAdmin": bool(is_admin),
        "shouldChangePassword": False,
        "notify": False,
    })


async def change_password(user_id: str, password: str) -> dict[str, Any]:
    # Immich v3.1 still exposes password reset through this administrator
    # endpoint. Keep it isolated here so a future API replacement is local.
    return await _request("PUT", f"/admin/users/{user_id}", {
        "password": password,
        "shouldChangePassword": False,
    })
