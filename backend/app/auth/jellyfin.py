from typing import Any

import httpx

from app.config import get_settings

_EMBY_AUTH = (
    'MediaBrowser Client="Homelab", Device="Server", DeviceId="homelab-local", Version="1.0"'
)


async def authenticate_jellyfin(username: str, password: str) -> dict[str, Any]:
    """
    Authenticate against Jellyfin /Users/AuthenticateByName.
    Returns user info dict or raises ValueError with a safe message.
    Never returns Jellyfin credentials to the caller.
    """
    settings = get_settings()
    if not settings.jellyfin_url:
        raise ValueError("Jellyfin is not configured on this server")

    url = f"{settings.jellyfin_url.rstrip('/')}/Users/AuthenticateByName"
    headers = {
        "X-Emby-Authorization": _EMBY_AUTH,
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True, trust_env=False) as client:
            r = await client.post(url, json={"Username": username, "Pw": password}, headers=headers)
    except Exception as e:
        raise ValueError(f"Could not reach Jellyfin: {type(e).__name__}")

    if r.status_code == 401:
        raise ValueError("Invalid username or password")
    if r.status_code >= 400:
        raise ValueError(f"Jellyfin returned HTTP {r.status_code}")

    try:
        data = r.json()
    except Exception:
        raise ValueError("Jellyfin returned an unexpected response")

    user = data.get("User") or {}
    user_id = user.get("Id") or ""
    if not user_id:
        raise ValueError("Jellyfin auth response missing user ID")

    policy = user.get("Policy") or {}
    return {
        "username": username.strip().lower(),
        "jellyfin_id": user_id,
        "is_admin": bool(policy.get("IsAdministrator", False)),
        "display_name": user.get("Name") or username,
    }


async def get_jellyfin_users() -> list:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return []
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
            r = await client.get(
                f"{settings.jellyfin_url.rstrip('/')}/Users",
                headers={"X-Emby-Token": settings.jellyfin_api_key},
            )
            return r.json() if r.status_code < 400 else []
    except Exception:
        return []
