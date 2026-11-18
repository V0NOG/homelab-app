from __future__ import annotations

import ipaddress
import asyncio
import time
import logging
import re
from typing import Any
from urllib.parse import urlparse

import httpx

from app.config import get_settings

logger = logging.getLogger("services.media.navidrome_admin")

_USERNAME_RE = re.compile(r"^[A-Za-z0-9._@+\-]{3,64}$")
_SESSION = None
_SESSION_LOCK = asyncio.Lock()


def _is_local_host(host: str) -> bool:
    """True for loopback/private IPs and local hostnames, so plain HTTP to a
    homelab Navidrome (e.g. http://192.168.1.201:4533) is allowed while HTTP to
    a public host is refused."""
    host = (host or "").strip().lower()
    if not host:
        return False
    if host == "localhost" or host.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip.is_link_local
    except ValueError:
        # A single-label hostname (e.g. a Docker service name like "navidrome")
        # is local; a dotted public domain is not.
        return "." not in host


class NavidromeAdminError(RuntimeError):
    """User-safe Navidrome admin failure."""


class NavidromeUnsupported(NavidromeAdminError):
    """Configured Navidrome version/API does not expose the requested action."""


def configured() -> bool:
    s = get_settings()
    return bool(s.navidrome_url and s.navidrome_admin_username and s.navidrome_admin_password)


def capabilities() -> dict[str, Any]:
    s = get_settings()
    enabled = configured()
    return {
        "supported": enabled,
        "configured": bool(s.navidrome_url),
        "admin_configured": enabled,
        "method": "native_api" if enabled else "not_configured",
        "status": "admin-api" if enabled else ("not_configured" if s.navidrome_url else "unavailable"),
        "list": enabled,
        "create": enabled,
        "password": enabled,
        "disable": False,   # Navidrome's native user model has no disabled flag
        "role": enabled,
        "delete": enabled,
        "note": "" if enabled else (
            "Navidrome automation needs NAVIDROME_ADMIN_USERNAME and NAVIDROME_ADMIN_PASSWORD. "
            "Until configured, Atrium can only show linked Navidrome credentials."
        ),
    }


def _base_url() -> str:
    raw = (get_settings().navidrome_url or "").strip().rstrip("/")
    if not raw:
        raise NavidromeAdminError("Navidrome URL is not configured")
    parsed = urlparse(raw)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise NavidromeAdminError("Invalid Navidrome URL")
    host = parsed.hostname or ""
    if parsed.scheme == "http" and not _is_local_host(host):
        raise NavidromeAdminError("Refusing non-local HTTP Navidrome admin URL")
    if parsed.username or parsed.password:
        raise NavidromeAdminError("Navidrome URL must not contain credentials")
    return raw


def _api(path: str) -> str:
    prefix = (get_settings().navidrome_admin_api_prefix or "/api").strip() or "/api"
    if not prefix.startswith("/"):
        prefix = "/" + prefix
    return f"{_base_url()}{prefix.rstrip('/')}/{path.lstrip('/')}"


def _validate_username(username: str) -> str:
    value = (username or "").strip().lower()
    if not _USERNAME_RE.match(value):
        raise ValueError("Username must be 3-64 safe characters")
    return value


async def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=float(get_settings().navidrome_admin_timeout_seconds or 10), trust_env=False)


async def _login(client: httpx.AsyncClient) -> dict[str, str]:
    global _SESSION
    s = get_settings()
    key = (_base_url(), s.navidrome_admin_username, s.navidrome_admin_password)
    async with _SESSION_LOCK:
        if _SESSION and _SESSION[0] == key and _SESSION[1] > time.monotonic():
            return dict(_SESSION[2])
        headers = await _login_uncached(client)
        _SESSION = (key, time.monotonic() + 240, dict(headers))
        return headers


async def _login_uncached(client: httpx.AsyncClient) -> dict[str, str]:
    s = get_settings()
    body = {"username": s.navidrome_admin_username, "password": s.navidrome_admin_password}
    attempts = [
        ("POST", f"{_base_url()}/auth/login", body),
        ("POST", f"{_base_url()}/login", body),
        ("POST", _api("/auth/login"), body),
        ("POST", _api("/login"), body),
    ]
    last_status = 0
    for method, url, payload in attempts:
        try:
            r = await client.request(method, url, json=payload)
        except httpx.HTTPError as e:
            raise NavidromeAdminError(f"Navidrome admin login failed: {type(e).__name__}")
        last_status = r.status_code
        if r.status_code == 404:
            continue
        if r.status_code >= 400:
            raise NavidromeAdminError(f"Navidrome admin login returned HTTP {r.status_code}")
        token = ""
        try:
            data = r.json()
            token = data.get("token") or data.get("accessToken") or data.get("jwt") or ""
        except Exception:
            data = {}
        headers = {"Content-Type": "application/json"}
        if token:
            # Navidrome's web API auth middleware (mapAuthHeader) reads the JWT
            # from X-ND-Authorization and copies it OVER the Authorization
            # header. Sending only Authorization gets overwritten with an empty
            # value → every /api/user call 401s. Send both; X-ND is the one that
            # actually authenticates.
            headers["Authorization"] = f"Bearer {token}"
            headers["X-ND-Authorization"] = f"Bearer {token}"
        cookie = r.headers.get("set-cookie")
        if cookie:
            headers["Cookie"] = cookie.split(";", 1)[0]
        logger.info(
            "Navidrome admin login OK via %s (token=%s cookie=%s)",
            url, "yes" if token else "no", "yes" if cookie else "no",
        )
        if not token and not cookie:
            logger.warning("Navidrome admin login returned no token or cookie from %s", url)
        return headers
    raise NavidromeUnsupported(f"Navidrome native login endpoint not found (last HTTP {last_status})")


def _normalise_user(raw: dict[str, Any]) -> dict[str, Any]:
    uid = raw.get("id") or raw.get("ID") or raw.get("userId") or raw.get("username") or raw.get("name") or ""
    username = raw.get("userName") or raw.get("username") or raw.get("name") or ""
    return {
        "id": str(uid),
        "username": str(username).lower(),
        "display_name": raw.get("name") or raw.get("displayName") or username,
        "enabled": not bool(raw.get("disabled") or raw.get("isDisabled")),
        "admin": bool(raw.get("isAdmin") or raw.get("admin") or raw.get("role") == "admin"),
        "raw": {k: raw.get(k) for k in ("lastLoginAt", "createdAt", "updatedAt") if k in raw},
    }


def _user_list(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, list):
        return [_normalise_user(u) for u in data if isinstance(u, dict)]
    if isinstance(data, dict):
        for key in ("users", "items", "data"):
            if isinstance(data.get(key), list):
                return [_normalise_user(u) for u in data[key] if isinstance(u, dict)]
    raise NavidromeUnsupported("Navidrome user-list response was not recognised")


async def list_users() -> list[dict[str, Any]]:
    global _SESSION
    if not configured():
        raise NavidromeUnsupported("Navidrome admin credentials are not configured")
    async with await _client() as client:
        headers = await _login(client)
        for path in ("/user", "/users"):
            url = _api(path)
            r = await client.get(url, headers=headers)
            if r.status_code == 401:
                _SESSION = None
                headers = await _login(client)
                r = await client.get(url, headers=headers)
            logger.info("Navidrome admin GET %s -> HTTP %s", url, r.status_code)
            if r.status_code == 404:
                continue
            if r.status_code in (401, 403):
                logger.warning("Navidrome admin GET %s unauthorised — check NAVIDROME_ADMIN_* credentials", url)
                raise NavidromeAdminError("Navidrome admin credentials were rejected (HTTP %d)" % r.status_code)
            if r.status_code >= 400:
                raise NavidromeAdminError(f"Navidrome user list returned HTTP {r.status_code}")
            return _user_list(r.json())
    raise NavidromeUnsupported("Navidrome native user endpoint not found")


async def _request_json(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    global _SESSION
    if not configured():
        raise NavidromeUnsupported("Navidrome admin credentials are not configured")
    async with await _client() as client:
        headers = await _login(client)
        url = _api(path)
        r = await client.request(method, url, headers=headers, json=body)
        if r.status_code == 401:
            _SESSION = None
            headers = await _login(client)
            r = await client.request(method, url, headers=headers, json=body)
        logger.info("Navidrome admin %s %s -> HTTP %s", method, url, r.status_code)
        if r.status_code == 404:
            raise NavidromeUnsupported("Navidrome native endpoint not found")
        if r.status_code == 409:
            raise ValueError("Navidrome user already exists")
        if r.status_code in (401, 403):
            logger.warning("Navidrome admin %s %s unauthorised — check NAVIDROME_ADMIN_* credentials", method, url)
            raise NavidromeAdminError("Navidrome admin credentials were rejected (HTTP %d)" % r.status_code)
        if r.status_code >= 400:
            snippet = (r.text or "")[:160].replace("\n", " ")
            logger.warning("Navidrome admin %s %s failed HTTP %s body=%s", method, url, r.status_code, snippet)
            raise NavidromeAdminError(f"Navidrome returned HTTP {r.status_code}")
        if r.status_code == 204 or not r.content:
            return {}
        return r.json()


async def create_user(username: str, password: str, is_admin: bool = False) -> dict[str, Any]:
    username = _validate_username(username)
    body = {"userName": username, "username": username, "name": username, "password": password, "isAdmin": bool(is_admin), "admin": bool(is_admin)}
    data = await _request_json("POST", "/user", body)
    if isinstance(data, dict):
        return _normalise_user(data.get("user") if isinstance(data.get("user"), dict) else data)
    return {"username": username, "enabled": True, "admin": bool(is_admin)}


async def libraries() -> list[dict[str, Any]]:
    data = await _request_json("GET", "/library?_start=0&_end=10000")
    if not isinstance(data, list) or any(not isinstance(row, dict) or not row.get("id") for row in data):
        raise NavidromeUnsupported("Navidrome library response was not recognised")
    return data


async def assign_library(user_id: str, library_id: int) -> None:
    await _request_json("PUT", f"/user/{user_id}/library", {"libraryIds": [library_id]})
    actual = await _request_json("GET", f"/user/{user_id}/library")
    if not isinstance(actual, list) or [int(row.get("id", 0)) for row in actual] != [library_id]:
        raise NavidromeAdminError("Navidrome did not confirm the private library assignment")


async def _update_user(user_id: str, changes: dict[str, Any]) -> None:
    """Read-merge-write a Navidrome user. Navidrome's native PUT replaces the
    record, so a partial body would blank fields like name/isAdmin — we fetch
    the current record first and merge the requested change into it."""
    if not user_id:
        raise KeyError("Navidrome user not found")
    if not configured():
        raise NavidromeUnsupported("Navidrome admin credentials are not configured")
    async with await _client() as client:
        headers = await _login(client)
        cur_url = _api(f"/user/{user_id}")
        current: dict[str, Any] = {}
        try:
            gr = await client.get(cur_url, headers=headers)
            if gr.status_code < 400 and gr.content:
                j = gr.json()
                current = j.get("user") if isinstance(j, dict) and isinstance(j.get("user"), dict) else j
                if not isinstance(current, dict):
                    current = {}
        except Exception:
            current = {}
        body = {**current, **changes}
        # Never resend a password unless we are explicitly changing it.
        if "password" not in changes:
            body.pop("password", None)
        r = await client.request("PUT", cur_url, headers=headers, json=body)
        logger.info("Navidrome admin PUT %s -> HTTP %s", cur_url, r.status_code)
        if r.status_code == 404:
            raise NavidromeUnsupported("Navidrome native user endpoint not found")
        if r.status_code in (401, 403):
            raise NavidromeAdminError("Navidrome admin credentials were rejected (HTTP %d)" % r.status_code)
        if r.status_code >= 400:
            snippet = (r.text or "")[:160].replace("\n", " ")
            logger.warning("Navidrome admin PUT %s failed HTTP %s body=%s", cur_url, r.status_code, snippet)
            raise NavidromeAdminError(f"Navidrome returned HTTP {r.status_code}")


async def change_password(user_id: str, password: str) -> None:
    await _update_user(user_id, {"password": password})


async def set_enabled(user_id: str, enabled: bool) -> None:
    # Navidrome has no enabled/disabled flag on users — the native model cannot
    # disable an account. Surface this honestly instead of pretending it worked.
    raise NavidromeUnsupported("Navidrome cannot disable users; remove the account instead")


async def set_admin(user_id: str, is_admin: bool) -> None:
    await _update_user(user_id, {"isAdmin": bool(is_admin), "admin": bool(is_admin)})


async def delete_user(user_id: str) -> None:
    if not user_id:
        raise KeyError("Navidrome user not found")
    users = await list_users()
    this = next((u for u in users if u.get("id") == user_id), None)
    admin_count = sum(1 for u in users if u.get("admin") and u.get("enabled", True))
    if this and this.get("admin") and admin_count <= 1:
        raise PermissionError("Refusing to delete the last Navidrome administrator")
    await _request_json("DELETE", f"/user/{user_id}")
