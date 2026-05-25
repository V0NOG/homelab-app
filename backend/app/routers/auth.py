"""
/api/v1/auth/*
  POST   /login               -> issue JWT
  GET    /me                  -> current user info
  POST   /logout              -> acknowledge (JWT is stateless)
  POST   /navidrome/link      -> validate + store Navidrome credentials
  GET    /navidrome/status    -> whether this user has linked Navidrome credentials
  DELETE /navidrome/link      -> remove stored Navidrome credentials
"""
import logging
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_auth
from app.auth.jellyfin import authenticate_jellyfin
from app.auth.jwt import create_token
from app.auth.navidrome_store import is_linked, link as nav_link, unlink as nav_unlink

logger = logging.getLogger("routers.auth")
router = APIRouter()

# ── Login rate limiting (per IP) ─────────────────────────────────────────────
_LOGIN_WINDOW_SEC = 300
_LOGIN_MAX_ATTEMPTS = 10
_login_attempts: dict = {}
_login_lock = threading.Lock()


def _check_login_rate(ip: str) -> bool:
    now = time.time()
    with _login_lock:
        # Prune expired entries for all IPs to prevent unbounded growth
        if len(_login_attempts) > 5000:
            expired = [k for k, v in _login_attempts.items()
                       if not any(now - t < _LOGIN_WINDOW_SEC for t in v)]
            for k in expired:
                del _login_attempts[k]
        times = [t for t in _login_attempts.get(ip, []) if now - t < _LOGIN_WINDOW_SEC]
        if len(times) >= _LOGIN_MAX_ATTEMPTS:
            _login_attempts[ip] = times
            return False
        times.append(now)
        _login_attempts[ip] = times
    return True
# ─────────────────────────────────────────────────────────────────────────────


@router.post("/login")
async def login(req: Request):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    username = (body.get("username") or "").strip()
    password = body.get("password") or ""

    if not username or not password:
        raise HTTPException(status_code=400, detail="username and password required")
    if len(username) > 128 or len(password) > 512:
        raise HTTPException(status_code=400, detail="Input too long")

    client_ip = req.client.host if req.client else "unknown"
    if not _check_login_rate(client_ip):
        logger.warning("Login rate limit hit for IP %s", client_ip)
        raise HTTPException(status_code=429, detail="Too many login attempts. Try again in a few minutes.")

    try:
        user_info = await authenticate_jellyfin(username, password)
    except ValueError as e:
        logger.warning("Login failed for %s: %s", username, e)
        raise HTTPException(status_code=401, detail=str(e))

    role = "admin" if user_info["is_admin"] else "user"
    token = create_token({
        "sub": user_info["username"],
        "display_name": user_info["display_name"],
        "jellyfin_id": user_info["jellyfin_id"],
        "role": role,
    })

    logger.info("Login OK: %s (role=%s)", user_info["username"], role)
    return JSONResponse({
        "success": True,
        "access_token": token,
        "username": user_info["username"],
        "display_name": user_info["display_name"],
        "role": role,
    })


@router.get("/me")
async def me(req: Request):
    claims = require_auth(req)
    return JSONResponse({
        "username": claims.get("sub"),
        "display_name": claims.get("display_name"),
        "role": claims.get("role"),
    })


@router.post("/logout")
async def logout():
    return JSONResponse({"success": True, "message": "Logged out"})


@router.post("/navidrome/link")
async def navidrome_link(req: Request):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")

    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    # Accept both `username`/`password` (frontend form) and `nav_user`/`nav_pass` (legacy)
    nav_user = (body.get("username") or body.get("nav_user") or "").strip()
    nav_pass = (body.get("password") or body.get("nav_pass") or "").strip()

    if not nav_user or not nav_pass:
        raise HTTPException(status_code=400, detail="nav_user and nav_pass required")
    if len(nav_user) > 128 or len(nav_pass) > 512:
        raise HTTPException(status_code=400, detail="Input too long")

    try:
        ok = await nav_link(jellyfin_id, nav_user, nav_pass)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    if not ok:
        raise HTTPException(status_code=401, detail="Invalid Navidrome credentials")

    logger.info("Navidrome linked for jellyfin_id=%s nav_user=%s", jellyfin_id, nav_user)
    return JSONResponse({"success": True, "nav_user": nav_user})


@router.get("/navidrome/status")
async def navidrome_status(req: Request):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    from app.auth.navidrome_store import get_credentials
    linked = is_linked(jellyfin_id)
    nav_user = ""
    if linked:
        creds = get_credentials(jellyfin_id)
        if creds:
            nav_user = creds[0]
    return JSONResponse({"linked": linked, "nav_user": nav_user})


@router.delete("/navidrome/link")
async def navidrome_unlink(req: Request):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    nav_unlink(jellyfin_id)
    logger.info("Navidrome unlinked for jellyfin_id=%s", jellyfin_id)
    return JSONResponse({"success": True})
