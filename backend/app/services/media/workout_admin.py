from __future__ import annotations

from typing import Any

import httpx

from app.config import get_settings


def _base_url() -> str:
    return str(getattr(get_settings(), "workout_admin_url", "") or "").rstrip("/")


def configured() -> bool:
    return bool(_base_url())


def capabilities() -> dict[str, Any]:
    available = configured()
    return {
        "supported": available,
        "configured": available,
        "list": available,
        "create": available,
        "password": False,
        "disable": False,
        "delete": available,
        "authentication": "jellyfin" if available else "",
        "auto_provision": available,
    }


async def _request(method: str, path: str, json: dict[str, Any] | None = None) -> Any:
    if not configured():
        raise RuntimeError("Workout user management is not configured")
    timeout = float(getattr(get_settings(), "workout_admin_timeout_seconds", 10.0) or 10.0)
    headers = {"X-PiMedia-Internal": "user-management-v1"}
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        response = await client.request(method, f"{_base_url()}{path}", headers=headers, json=json)
    if response.status_code >= 400:
        try:
            detail = response.json().get("error") or response.json().get("detail")
        except Exception:
            detail = ""
        raise RuntimeError(str(detail or f"Workout returned HTTP {response.status_code}"))
    return response.json()


async def list_users() -> list[dict[str, Any]]:
    data = await _request("GET", "/internal/admin/users")
    return data.get("users", []) if isinstance(data, dict) else []


async def create_user(username: str, jellyfin_id: str, display_name: str = "") -> dict[str, Any]:
    return await _request("POST", "/internal/admin/users", {
        "username": username,
        "jellyfinId": jellyfin_id,
        "displayName": display_name,
    })


async def sync_users(users: list[dict[str, Any]]) -> dict[str, Any]:
    clean = []
    seen = set()
    for user in users:
        username = str(user.get("username") or "").strip().lower()
        jellyfin_id = str(user.get("jellyfin_id") or user.get("id") or "").strip()
        if not username or not jellyfin_id or jellyfin_id in seen:
            continue
        seen.add(jellyfin_id)
        clean.append({
            "username": username,
            "jellyfinId": jellyfin_id,
            "displayName": str(user.get("display_name") or "").strip(),
        })
    return await _request("POST", "/internal/admin/users/sync", {"users": clean})


async def delete_user(username: str) -> dict[str, Any]:
    return await _request("DELETE", f"/internal/admin/users/{username}")
