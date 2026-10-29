"""First-run setup: the one-time setup code and service bootstrapping.

A fresh install has no Jellyfin admin yet, so nobody can sign in. Instead the
server prints a one-time setup code (logs, and a 0600 file the installer
reads back). Whoever holds it can run the first-run wizard, which creates the
Jellyfin admin, its libraries and an API key, then signs the same admin into
Navidrome and Audiobookshelf. Finishing setup deletes the code for good.
"""
import hmac
import json
import logging
import os
import secrets
import time
from pathlib import Path
from typing import Any, Optional

from urllib.parse import urlparse

import httpx

from app.config import Settings, get_settings, setup_complete

logger = logging.getLogger("services.setup_wizard")

SETUP_CODE_FILENAME = "setup_code"
SETUP_STATE_FILENAME = "setup_state.json"
# A code that sat unused this long is replaced (and the new one logged), so an
# old log line or screenshot stops working.
CODE_TTL_SECONDS = 24 * 60 * 60
# No 0/O, 1/I/L: the code is read off a terminal and typed on a phone.
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_MAX_FAILURES = 20

_EMBY_AUTH = 'MediaBrowser Client="PiMedia Setup", Device="Server", DeviceId="pimedia-setup", Version="1.0"'
_TIMEOUT = 10.0

_state = {"failures": 0}

# Library folders the installer creates, as Jellyfin sees them.
DEFAULT_LIBRARIES = [
    {"name": "Movies", "type": "movies", "folder": "Movies"},
    {"name": "Shows", "type": "tvshows", "folder": "TV"},
    {"name": "Music", "type": "music", "folder": "Music"},
]


def setup_code_path(base: Optional[Settings] = None) -> Path:
    base = base or Settings()
    return Path(base.app_user_data_dir) / "_system" / SETUP_CODE_FILENAME


def _new_code() -> str:
    raw = "".join(secrets.choice(_ALPHABET) for _ in range(8))
    return f"{raw[:4]}-{raw[4:]}"


def _normalise(code: str) -> str:
    raw = "".join(ch for ch in (code or "").upper() if ch.isalnum())
    return f"{raw[:4]}-{raw[4:]}" if len(raw) == 8 else ""


def ensure_setup_code() -> Optional[str]:
    """Return the current setup code, creating one while setup is unfinished."""
    if setup_complete():
        return None
    path = setup_code_path()
    try:
        code = path.read_text().strip()
        fresh = time.time() - path.stat().st_mtime < CODE_TTL_SECONDS
        if _normalise(code) == code and fresh:
            return code
        if not fresh:
            logger.warning("setup code expired; making a new one")
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("setup code file unreadable; replacing it")
    code = _new_code()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(code + "\n")
    os.chmod(tmp, 0o600)
    tmp.replace(path)
    # Startup logs the code itself; one made later (expiry, too many wrong
    # guesses) is logged here so the owner can still find it.
    if _state.get("announced"):
        logger.warning("PiMedia is not set up yet. Open PiMedia in a browser and enter setup code %s", code)
    return code


def announce_setup_code() -> None:
    code = ensure_setup_code()
    _state["announced"] = True
    if code:
        logger.warning("PiMedia is not set up yet. Open PiMedia in a browser and enter setup code %s", code)


def check_setup_code(code: str) -> bool:
    current = ensure_setup_code()
    if not current:
        return False
    ok = hmac.compare_digest(_normalise(code), current)
    if ok:
        _state["failures"] = 0
        return True
    _state["failures"] += 1
    if _state["failures"] >= _MAX_FAILURES:
        # Too many guesses from anywhere: retire the code. The owner reads the
        # new one from the logs or the installer.
        setup_code_path().unlink(missing_ok=True)
        _state["failures"] = 0
        ensure_setup_code()
    return False


def clear_setup_code() -> None:
    setup_code_path().unlink(missing_ok=True)
    _state_path().unlink(missing_ok=True)


def _state_path() -> Path:
    return setup_code_path().with_name(SETUP_STATE_FILENAME)


def load_progress() -> dict[str, Any]:
    """Non-secret wizard progress, so a reloaded wizard can resume."""
    try:
        data = json.loads(_state_path().read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_progress(**values: Any) -> None:
    data = {**load_progress(), **values}
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


# ── Jellyfin ────────────────────────────────────────────────────────────────

def _jf(url: str, path: str) -> str:
    return f"{url.rstrip('/')}{path}"


def _token_auth(token: str) -> dict[str, str]:
    return {"Authorization": f'{_EMBY_AUTH}, Token="{token}"', "X-Emby-Token": token}


async def probe_jellyfin(url: str) -> dict[str, Any]:
    url = (url or "").strip().rstrip("/")
    if not url.startswith(("http://", "https://")):
        return {"reachable": False, "error": "Enter an address starting with http:// or https://"}
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False) as client:
            r = await client.get(_jf(url, "/System/Info/Public"))
            r.raise_for_status()
            info = r.json()
    except Exception as exc:  # noqa: BLE001 - reported to the wizard
        return {"reachable": False, "error": f"Couldn't reach Jellyfin ({type(exc).__name__})"}
    return {
        "reachable": True,
        "url": url,
        "server_name": info.get("ServerName") or "Jellyfin",
        "version": info.get("Version") or "",
        "needs_wizard": not info.get("StartupWizardCompleted", True),
    }


async def _run_jellyfin_startup(client: httpx.AsyncClient, url: str, username: str, password: str) -> None:
    headers = {"Authorization": _EMBY_AUTH}
    r = await client.post(_jf(url, "/Startup/Configuration"), headers=headers, json={
        "UICulture": "en-US", "MetadataCountryCode": "US", "PreferredMetadataLanguage": "en",
    })
    r.raise_for_status()
    # Jellyfin creates its first user on this GET; the POST names it.
    r = await client.get(_jf(url, "/Startup/User"), headers=headers)
    r.raise_for_status()
    r = await client.post(_jf(url, "/Startup/User"), headers=headers, json={"Name": username, "Password": password})
    r.raise_for_status()
    r = await client.post(_jf(url, "/Startup/RemoteAccess"), headers=headers, json={
        "EnableRemoteAccess": True, "EnableAutomaticPortMapping": False,
    })
    r.raise_for_status()
    r = await client.post(_jf(url, "/Startup/Complete"), headers=headers)
    r.raise_for_status()


async def _jellyfin_login(client: httpx.AsyncClient, url: str, username: str, password: str) -> dict[str, Any]:
    r = await client.post(_jf(url, "/Users/AuthenticateByName"), headers={"Authorization": _EMBY_AUTH},
                          json={"Username": username, "Pw": password})
    if r.status_code == 401:
        raise ValueError("Jellyfin didn't accept that username and password")
    r.raise_for_status()
    data = r.json()
    user = data.get("User") or {}
    if not (user.get("Policy") or {}).get("IsAdministrator"):
        raise ValueError("That Jellyfin account isn't an administrator")
    return data


async def _ensure_api_key(client: httpx.AsyncClient, url: str, token: str) -> str:
    headers = _token_auth(token)

    async def find() -> str:
        r = await client.get(_jf(url, "/Auth/Keys"), headers=headers)
        r.raise_for_status()
        for item in (r.json() or {}).get("Items") or []:
            if item.get("AppName") == "PiMedia" and item.get("AccessToken"):
                return item["AccessToken"]
        return ""

    key = await find()
    if key:
        return key
    r = await client.post(_jf(url, "/Auth/Keys"), headers=headers, params={"app": "PiMedia"})
    r.raise_for_status()
    key = await find()
    if not key:
        raise ValueError("Jellyfin didn't return an API key")
    return key


async def _ensure_libraries(client: httpx.AsyncClient, url: str, token: str, media_path: str) -> list[str]:
    headers = _token_auth(token)
    r = await client.get(_jf(url, "/Library/VirtualFolders"), headers=headers)
    r.raise_for_status()
    existing = {(f.get("Name") or "").lower() for f in r.json() or []}
    added = []
    for lib in DEFAULT_LIBRARIES:
        if lib["name"].lower() in existing:
            continue
        path = f"{media_path.rstrip('/')}/{lib['folder']}"
        r = await client.post(
            _jf(url, "/Library/VirtualFolders"),
            headers=headers,
            params={"name": lib["name"], "collectionType": lib["type"], "paths": path, "refreshLibrary": "true"},
            json={"LibraryOptions": {}},
        )
        if r.status_code < 400:
            added.append(lib["name"])
        else:
            logger.warning("jellyfin library %s not created: HTTP %s", lib["name"], r.status_code)
    return added


async def connect_jellyfin(url: str, username: str, password: str, media_path: str = "/media",
                           create_libraries: bool = True) -> dict[str, Any]:
    """Create (or sign in as) the Jellyfin admin and mint PiMedia's API key."""
    probe = await probe_jellyfin(url)
    if not probe["reachable"]:
        raise ValueError(probe["error"])
    url = probe["url"]
    try:
        async with httpx.AsyncClient(timeout=30.0, trust_env=False) as client:
            created = False
            if probe["needs_wizard"]:
                await _run_jellyfin_startup(client, url, username, password)
                created = True
            data = await _jellyfin_login(client, url, username, password)
            token = data.get("AccessToken") or ""
            api_key = await _ensure_api_key(client, url, token)
            libraries = await _ensure_libraries(client, url, token, media_path) if create_libraries else []
    except httpx.HTTPError as exc:
        raise ValueError(f"Jellyfin setup failed ({type(exc).__name__})")
    return {"url": url, "api_key": api_key, "created_admin": created, "libraries_added": libraries,
            "server_name": probe["server_name"]}


# ── Navidrome and Audiobookshelf ───────────────────────────────────────────

def _is_bundled(url: str) -> bool:
    return (urlparse(url or "").hostname or "") == "jellyfin"


async def probe_url(url: str, path: str = "/") -> bool:
    if not url:
        return False
    try:
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            r = await client.get(url.rstrip("/") + path)
            return r.status_code < 500
    except Exception:  # noqa: BLE001
        return False


async def connect_navidrome(url: str, username: str, password: str) -> dict[str, Any]:
    """Create Navidrome's first admin if it has none, then check the login."""
    url = url.rstrip("/")
    async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False) as client:
        r = await client.post(f"{url}/auth/login", json={"username": username, "password": password})
        created = False
        if r.status_code >= 400:
            c = await client.post(f"{url}/auth/createAdmin", json={"username": username, "password": password})
            if c.status_code >= 400:
                raise ValueError("Navidrome already has an admin with a different password")
            created = True
    return {"url": url, "created_admin": created}


async def connect_audiobookshelf(url: str, username: str, password: str) -> dict[str, Any]:
    """Initialise Audiobookshelf's root user if needed and add a library."""
    url = url.rstrip("/")
    async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False) as client:
        status = (await client.get(f"{url}/status")).json()
        created = False
        if not status.get("isInit"):
            r = await client.post(f"{url}/init", json={"newRoot": {"username": username, "password": password}})
            r.raise_for_status()
            created = True
        r = await client.post(f"{url}/login", json={"username": username, "password": password})
        if r.status_code >= 400:
            raise ValueError("Audiobookshelf didn't accept that username and password")
        user = (r.json() or {}).get("user") or {}
        token = user.get("token") or ""
        if not token:
            raise ValueError("Audiobookshelf didn't return a token")
        headers = {"Authorization": f"Bearer {token}"}
        libs = (await client.get(f"{url}/api/libraries", headers=headers)).json().get("libraries") or []
        book_lib = next((lib for lib in libs if lib.get("mediaType") == "book"), None)
        if not book_lib:
            r = await client.post(f"{url}/api/libraries", headers=headers, json={
                "name": "Audiobooks", "mediaType": "book",
                "folders": [{"fullPath": "/audiobooks"}], "provider": "audible",
            })
            r.raise_for_status()
            book_lib = r.json()
    return {"url": url, "api_token": token, "library_id": book_lib.get("id") or "", "created_admin": created}


async def service_overview() -> dict[str, Any]:
    s = get_settings()
    jellyfin = await probe_jellyfin(s.jellyfin_url) if s.jellyfin_url else {"reachable": False}
    return {
        "progress": load_progress(),
        "jellyfin": {"url": s.jellyfin_url, **jellyfin, "connected": bool(s.jellyfin_url and s.jellyfin_api_key),
                     "bundled": _is_bundled(s.jellyfin_url)},
        "navidrome": {"url": s.navidrome_url, "reachable": await probe_url(s.navidrome_url, "/ping"),
                      "connected": bool(s.navidrome_user and s.navidrome_password)},
        "audiobookshelf": {"url": s.audiobookshelf_url, "reachable": await probe_url(s.audiobookshelf_url, "/healthcheck"),
                           "connected": bool(s.audiobookshelf_api_token)},
        "transmission": {"host": s.transmission_host, "port": s.transmission_port},
        "tmdb": {"connected": bool(s.tmdb_api_key)},
    }

