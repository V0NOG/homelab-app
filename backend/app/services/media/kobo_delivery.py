"""
Send to Kobo — real delivery via Dropbox cloud-storage sideloading.

Recent Kobo eReaders (Clara 2E / Clara Colour / Clara BW, Libra 2 / Libra
Colour, Sage, Elipsa 2E and newer) can sync books directly from a linked
Dropbox account. PiMedia implements "Send to Kobo" by uploading the book
server-side into the user's Dropbox; the Kobo imports it on the next sync.
This is an officially supported Kobo path — there is no Kobo email gateway,
so we never pretend a local PiMedia download URL is "Send to Kobo".

Auth uses the Dropbox OAuth 2 authorization-code flow with PKCE (no app
secret required for public apps) and an offline refresh token. The refresh
token is encrypted at rest via app.auth.ereader_credentials and is never
returned to the frontend or logged.

If DROPBOX_APP_KEY is not configured, every entry point returns a clear
"provider not configured" state and the UI shows setup instructions.
"""
from __future__ import annotations

import base64
import hashlib
import logging
import secrets
import time
import urllib.parse
from pathlib import Path
from typing import Any, Optional

import httpx

from app.auth import ereader_credentials as cred
from app.config import get_settings

logger = logging.getLogger("services.media.kobo_delivery")

_AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize"
_TOKEN_URL = "https://api.dropboxapi.com/oauth2/token"
_ACCOUNT_URL = "https://api.dropboxapi.com/2/users/get_current_account"
_UPLOAD_URL = "https://content.dropboxapi.com/2/files/upload"

# Scopes needed to write a book and read account display name.
_SCOPES = "account_info.read files.content.write files.metadata.write"

# In-memory OAuth state (CSRF + PKCE). Short-lived; pruned on access.
_OAUTH_STATES: dict[str, dict[str, Any]] = {}
_STATE_TTL = 600


def _ref(dest_id: str) -> str:
    return f"kobo:{dest_id}"


def provider_configured() -> bool:
    return bool((get_settings().dropbox_app_key or "").strip())


def redirect_uri() -> str:
    return (get_settings().dropbox_redirect_uri or "").strip()


def provider_status() -> dict[str, Any]:
    """Admin/user-facing capability summary (no secrets)."""
    s = get_settings()
    configured = provider_configured()
    has_redirect = bool(redirect_uri())
    crypto = cred.available()
    ready = configured and has_redirect and crypto
    reason = ""
    if not configured:
        reason = "Dropbox app key not configured on the server"
    elif not has_redirect:
        reason = "Dropbox redirect URI not configured on the server"
    elif not crypto:
        reason = "Server is missing the cryptography package for encrypted tokens"
    return {
        "provider": "dropbox",
        "configured": configured,
        "ready": ready,
        "reason": reason,
        "app_key_present": configured,
        "redirect_uri_present": has_redirect,
        "crypto_available": crypto,
    }


def _prune_states() -> None:
    now = time.time()
    for key in [k for k, v in _OAUTH_STATES.items() if v.get("exp", 0) < now]:
        _OAUTH_STATES.pop(key, None)


def start_oauth(jellyfin_id: str, dest_id: str) -> dict[str, Any]:
    """Begin a Dropbox connect flow. Returns an authorize URL + state.

    Raises ValueError when the provider is not fully configured."""
    status = provider_status()
    if not status["configured"]:
        raise ValueError("Kobo (Dropbox) delivery is not configured by the admin")
    if not redirect_uri():
        raise ValueError("Dropbox redirect URI is not configured by the admin")
    if not status["crypto_available"]:
        raise ValueError("Server cannot store provider tokens securely (cryptography missing)")

    _prune_states()
    verifier = secrets.token_urlsafe(64)[:128]
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).rstrip(b"=").decode()
    state = secrets.token_urlsafe(24)
    _OAUTH_STATES[state] = {
        "jellyfin_id": jellyfin_id,
        "dest_id": dest_id,
        "verifier": verifier,
        "exp": time.time() + _STATE_TTL,
    }
    params = {
        "client_id": get_settings().dropbox_app_key.strip(),
        "response_type": "code",
        "redirect_uri": redirect_uri(),
        "state": state,
        "token_access_type": "offline",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": _SCOPES,
    }
    return {"authorize_url": f"{_AUTHORIZE_URL}?{urllib.parse.urlencode(params)}", "state": state}


def peek_state(state: str) -> Optional[dict[str, Any]]:
    _prune_states()
    entry = _OAUTH_STATES.get(state)
    if not entry:
        return None
    return {"jellyfin_id": entry["jellyfin_id"], "dest_id": entry["dest_id"]}


async def complete_oauth(state: str, code: str) -> dict[str, Any]:
    """Exchange the authorization code, encrypt + store the refresh token.

    Returns {jellyfin_id, dest_id, account_name}. Raises ValueError on a
    bad/expired state or a failed exchange."""
    _prune_states()
    entry = _OAUTH_STATES.pop(state, None)
    if not entry:
        raise ValueError("Authorization state expired or invalid — start the Kobo connection again")
    if not code:
        raise ValueError("Dropbox did not return an authorization code")

    settings = get_settings()
    data = {
        "code": code,
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri(),
        "code_verifier": entry["verifier"],
        "client_id": settings.dropbox_app_key.strip(),
    }
    if settings.dropbox_app_secret.strip():
        data["client_secret"] = settings.dropbox_app_secret.strip()

    async with httpx.AsyncClient(timeout=15.0, trust_env=False) as client:
        r = await client.post(_TOKEN_URL, data=data)
    if r.status_code >= 400:
        logger.warning("Dropbox token exchange failed status=%s", r.status_code)
        raise ValueError("Dropbox rejected the connection. Please try again.")
    payload = r.json()
    refresh_token = payload.get("refresh_token")
    access_token = payload.get("access_token")
    if not refresh_token:
        raise ValueError("Dropbox did not return an offline token — check the app's access type")

    account_name = ""
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            a = await client.post(_ACCOUNT_URL, headers={"Authorization": f"Bearer {access_token}"})
        if a.status_code < 400:
            acc = a.json()
            account_name = (acc.get("name") or {}).get("display_name") or acc.get("email") or ""
    except Exception:
        account_name = ""

    cred.put(entry["jellyfin_id"], _ref(entry["dest_id"]), {
        "provider": "dropbox",
        "refresh_token": refresh_token,
        "account_name": account_name,
        "connected_at": int(time.time()),
    })
    return {"jellyfin_id": entry["jellyfin_id"], "dest_id": entry["dest_id"], "account_name": account_name}


def connection_meta(jellyfin_id: str, dest_id: str) -> dict[str, Any]:
    """Safe (non-secret) metadata about a stored Dropbox connection."""
    try:
        data = cred.get(jellyfin_id, _ref(dest_id))
    except cred.CredentialStoreUnavailable:
        return {"connected": False, "state": "unavailable", "account_name": ""}
    if not data or not data.get("refresh_token"):
        return {"connected": False, "state": "disconnected", "account_name": ""}
    return {
        "connected": True,
        "state": "connected",
        "account_name": data.get("account_name") or "",
        "connected_at": data.get("connected_at"),
    }


def disconnect(jellyfin_id: str, dest_id: str) -> None:
    try:
        cred.delete(jellyfin_id, _ref(dest_id))
    except Exception:
        pass


async def _access_token(jellyfin_id: str, dest_id: str) -> str:
    data = cred.get(jellyfin_id, _ref(dest_id))
    if not data or not data.get("refresh_token"):
        raise KoboNotConnected("Kobo is not connected to Dropbox — reconnect in Settings")
    settings = get_settings()
    body = {
        "grant_type": "refresh_token",
        "refresh_token": data["refresh_token"],
        "client_id": settings.dropbox_app_key.strip(),
    }
    if settings.dropbox_app_secret.strip():
        body["client_secret"] = settings.dropbox_app_secret.strip()
    async with httpx.AsyncClient(timeout=15.0, trust_env=False) as client:
        r = await client.post(_TOKEN_URL, data=body)
    if r.status_code in (400, 401):
        raise KoboCredentialsExpired("Dropbox authorisation expired — reconnect Kobo in Settings")
    if r.status_code >= 400:
        raise KoboDeliveryError("Could not reach Dropbox to refresh authorisation")
    token = r.json().get("access_token")
    if not token:
        raise KoboCredentialsExpired("Dropbox did not return an access token — reconnect Kobo")
    return token


async def test_connection(jellyfin_id: str, dest: dict[str, Any]) -> dict[str, Any]:
    """Verify the stored Dropbox token still works (no upload). Returns
    {ok, account_name}. Raises typed errors on failure."""
    if not provider_configured():
        raise KoboProviderUnavailable("Send to Kobo is not configured by the admin")
    token = await _access_token(jellyfin_id, dest.get("id") or "")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.post(_ACCOUNT_URL, headers={"Authorization": f"Bearer {token}"})
    if r.status_code in (401, 403):
        raise KoboCredentialsExpired("Dropbox authorisation expired — reconnect Kobo in Settings")
    if r.status_code >= 400:
        raise KoboDeliveryError("Could not reach Dropbox")
    acc = r.json()
    return {"ok": True, "account_name": (acc.get("name") or {}).get("display_name") or acc.get("email") or ""}


def _remote_target(dest: dict[str, Any], filename: str) -> str:
    folder = (dest.get("remote_path") or "/").strip()
    if not folder.startswith("/"):
        folder = "/" + folder
    folder = folder.rstrip("/")
    safe_name = filename.replace("\n", " ").strip("/") or "book"
    return f"{folder}/{safe_name}" if folder else f"/{safe_name}"


async def upload(jellyfin_id: str, dest: dict[str, Any], file_path: Path, title: str = "") -> dict[str, Any]:
    """Upload a file to the user's Dropbox for Kobo sync.

    Returns {ok, message, remote_path}. Raises typed errors so callers can
    map them to actionable, non-technical messages."""
    if not provider_configured():
        raise KoboProviderUnavailable("Send to Kobo is not configured by the admin")
    dest_id = dest.get("id") or ""
    token = await _access_token(jellyfin_id, dest_id)
    target = _remote_target(dest, file_path.name)
    api_arg = (
        '{"path":' + _json_str(target) + ',"mode":"overwrite","mute":true,"autorename":true}'
    )
    try:
        body = file_path.read_bytes()
    except Exception as e:
        raise KoboDeliveryError(f"Could not read the book file: {type(e).__name__}")
    async with httpx.AsyncClient(timeout=120.0, trust_env=False) as client:
        r = await client.post(
            _UPLOAD_URL,
            headers={
                "Authorization": f"Bearer {token}",
                "Dropbox-API-Arg": api_arg,
                "Content-Type": "application/octet-stream",
            },
            content=body,
        )
    if r.status_code in (401, 403):
        raise KoboCredentialsExpired("Dropbox authorisation expired — reconnect Kobo in Settings")
    if r.status_code >= 400:
        logger.warning("Dropbox upload failed status=%s", r.status_code)
        raise KoboDeliveryError("Dropbox rejected the upload — check the folder in Settings")
    return {"ok": True, "message": "Uploaded to Dropbox for Kobo sync", "remote_path": target}


def _json_str(value: str) -> str:
    import json
    return json.dumps(value)


class KoboDeliveryError(RuntimeError):
    """Generic, user-safe Kobo delivery failure."""


class KoboProviderUnavailable(KoboDeliveryError):
    """Provider not configured by the admin."""


class KoboNotConnected(KoboDeliveryError):
    """User has not linked Dropbox for this device."""


class KoboCredentialsExpired(KoboDeliveryError):
    """Stored Dropbox token is expired/revoked; reconnection required."""
