from typing import Any

import httpx

from app.config import get_settings

_EMBY_AUTH = (
    'MediaBrowser Client="Homelab", Device="Server", DeviceId="homelab-local", Version="1.0"'
)


def _api_headers(key: str) -> dict[str, str]:
    # Jellyfin 12 only honours X-Emby-Token with EnableLegacyAuthorization on;
    # the token inside the Authorization header works everywhere.
    return {"Authorization": f'{_EMBY_AUTH}, Token="{key}"', "X-Emby-Token": key}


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
        "Authorization": _EMBY_AUTH,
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
                headers=_api_headers(settings.jellyfin_api_key),
            )
            return r.json() if r.status_code < 400 else []
    except Exception:
        return []


async def get_jellyfin_user(user_id: str) -> dict[str, Any]:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key or not user_id:
        return {}
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False) as client:
            r = await client.get(
                f"{settings.jellyfin_url.rstrip('/')}/Users/{user_id}",
                headers=_api_headers(settings.jellyfin_api_key),
            )
            return r.json() if r.status_code < 400 else {}
    except Exception:
        return {}


async def is_jellyfin_admin(user_id: str) -> bool:
    user = await get_jellyfin_user(user_id)
    return bool((user.get("Policy") or {}).get("IsAdministrator", False))


async def create_jellyfin_user(username: str, password: str) -> dict[str, Any]:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        raise RuntimeError("Jellyfin admin API is not configured")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.post(
            f"{settings.jellyfin_url.rstrip('/')}/Users/New",
            headers=_api_headers(settings.jellyfin_api_key),
            json={"Name": username, "Password": password},
        )
    if r.status_code >= 400:
        raise RuntimeError(f"Jellyfin returned HTTP {r.status_code}")
    return r.json()


async def set_jellyfin_password(user_id: str, password: str) -> None:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        raise RuntimeError("Jellyfin admin API is not configured")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.post(
            f"{settings.jellyfin_url.rstrip('/')}/Users/{user_id}/Password",
            headers=_api_headers(settings.jellyfin_api_key),
            json={"NewPw": password, "ResetPassword": False},
        )
    if r.status_code >= 400:
        raise RuntimeError(f"Jellyfin returned HTTP {r.status_code}")


async def update_jellyfin_policy(user_id: str, policy: dict[str, Any]) -> None:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        raise RuntimeError("Jellyfin admin API is not configured")
    current = await get_jellyfin_user(user_id)
    merged = {**(current.get("Policy") or {}), **policy}
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.post(
            f"{settings.jellyfin_url.rstrip('/')}/Users/{user_id}/Policy",
            headers=_api_headers(settings.jellyfin_api_key),
            json=merged,
        )
    if r.status_code >= 400:
        raise RuntimeError(f"Jellyfin returned HTTP {r.status_code}")


async def delete_jellyfin_user(user_id: str) -> None:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        raise RuntimeError("Jellyfin admin API is not configured")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.delete(
            f"{settings.jellyfin_url.rstrip('/')}/Users/{user_id}",
            headers=_api_headers(settings.jellyfin_api_key),
        )
    if r.status_code >= 400:
        raise RuntimeError(f"Jellyfin returned HTTP {r.status_code}")
