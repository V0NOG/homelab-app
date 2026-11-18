import logging
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_auth
from app.auth import revocation, user_preferences
from app.auth.jellyfin import is_jellyfin_admin
from app.services.client_ip import client_ip
from app.services import events
from app.services.media import user_management

logger = logging.getLogger("routers.admin")
router = APIRouter()

_WINDOW_SEC = 300
_MAX_MUTATIONS = 12
_mutation_hits: dict[str, list[float]] = {}
_mutation_lock = threading.Lock()


async def _require_verified_admin(req: Request) -> dict:
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id or not await is_jellyfin_admin(jellyfin_id):
        raise HTTPException(status_code=403, detail="Admin access required")
    return claims


def _rate_limit(req: Request) -> None:
    ip = client_ip(req)
    now = time.time()
    with _mutation_lock:
        hits = [t for t in _mutation_hits.get(ip, []) if now - t < _WINDOW_SEC]
        if len(hits) >= _MAX_MUTATIONS:
            _mutation_hits[ip] = hits
            raise HTTPException(status_code=429, detail="Too many user-management changes. Try again in a few minutes.")
        hits.append(now)
        _mutation_hits[ip] = hits


def _scrub(value):
    if isinstance(value, dict):
        return {k: _scrub(v) for k, v in value.items() if k.lower() not in {"token", "access_token", "refresh_token", "password", "secret"}}
    if isinstance(value, list):
        return [_scrub(v) for v in value]
    return value


@router.get("/users")
async def admin_users(req: Request):
    await _require_verified_admin(req)
    return JSONResponse(_scrub(await user_management.list_users()))


@router.get("/users/capabilities")
async def admin_user_capabilities(req: Request):
    await _require_verified_admin(req)
    return JSONResponse({"capabilities": user_management.capabilities()})


@router.post("/users/workout/sync")
async def admin_sync_workout_users(req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    try:
        return JSONResponse(_scrub(await user_management.sync_workout_users()))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.post("/users")
async def admin_create_user(req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    try:
        body = await req.json()
        kwargs = {
            "admin": bool(body.get("admin", False)),
            "services": body.get("services") if isinstance(body.get("services"), dict) else None,
            "immich_email": str(body.get("immich_email") or "").strip(),
        }
        try:
            result = await user_management.create_user(body.get("username") or "", body.get("password") or "", **kwargs)
        except TypeError:
            result = await user_management.create_user(body.get("username") or "", body.get("password") or "", admin=kwargs["admin"])
        return JSONResponse(_scrub(result))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/users/music/sync")
async def admin_sync_personal_music(req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    from app.services.music.personal_accounts import reconcile
    return JSONResponse(_scrub(await reconcile()))


@router.post("/users/{username}/password")
async def admin_change_password(username: str, req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    try:
        body = await req.json()
        result = await user_management.change_password(username, body.get("password") or "")
        revocation.revoke_user(username)
        return JSONResponse(_scrub(result))
    except KeyError:
        raise HTTPException(status_code=404, detail="User not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/users/{username}/enabled")
async def admin_set_enabled(username: str, req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    try:
        body = await req.json()
        enabled = bool(body.get("enabled", True))
        result = await user_management.set_enabled(username, enabled)
        if not enabled:
            revocation.revoke_user(username)
        return JSONResponse(_scrub(result))
    except KeyError:
        raise HTTPException(status_code=404, detail="User not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/users/{username}/preferences")
async def admin_set_user_preferences(username: str, req: Request):
    await _require_verified_admin(req)
    _rate_limit(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    supported = {"files_access_enabled", "files_media_root_enabled", "manage_series_enabled"}
    allowed = {key: body[key] for key in supported & body.keys()} if isinstance(body, dict) else {}
    if not allowed:
        raise HTTPException(status_code=400, detail="No supported preferences supplied")
    if not all(isinstance(value, bool) for value in allowed.values()):
        raise HTTPException(status_code=400, detail="Permissions must be true or false")
    preferences = user_preferences.update_preferences(username, allowed)
    events.publish("settings.changed", {"reason": "user-access"})
    return JSONResponse({"ok": True, "preferences": preferences})


@router.delete("/users/{username}")
async def admin_delete_user(username: str, req: Request):
    claims = await _require_verified_admin(req)
    _rate_limit(req)
    try:
        body = await req.json()
    except Exception:
        body = {}
    try:
        result = await user_management.delete_user(username, claims.get("jellyfin_id") or "", body.get("confirm") or "")
        revocation.revoke_user(username)
        return JSONResponse(_scrub(result))
    except PermissionError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except KeyError:
        raise HTTPException(status_code=404, detail="User not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
