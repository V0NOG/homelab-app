"""
/api/v1/auth/*
  POST   /login               -> issue JWT
  GET    /me                  -> current user info
  POST   /logout              -> acknowledge (JWT is stateless)
  POST   /navidrome/link      -> validate + store Navidrome credentials
  GET    /navidrome/status    -> whether this user has linked Navidrome credentials
  DELETE /navidrome/link      -> remove stored Navidrome credentials
  POST   /kindle/link         -> store user's @kindle.com address
  GET    /kindle/status       -> linked state + admin sender email
  DELETE /kindle/link         -> remove stored Kindle address
"""
import html
import logging
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse

from app.auth.deps import require_auth
from app.auth.jellyfin import authenticate_jellyfin
from app.auth.jwt import create_token
from app.auth.navidrome_store import is_linked, link as nav_link, unlink as nav_unlink
from app.auth import kindle_store, reading_destinations
from app.services import kindle as kindle_service
from app.services.media import kobo_delivery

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
        "is_admin": claims.get("role") == "admin",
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


def _require_jellyfin_id(req: Request) -> str:
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    return jellyfin_id


@router.post("/kindle/link")
async def kindle_link(req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    addr = (body.get("kindle_email") or body.get("email") or "").strip()
    if not addr:
        raise HTTPException(status_code=400, detail="kindle_email required")
    if len(addr) > 200:
        raise HTTPException(status_code=400, detail="kindle_email too long")
    try:
        ok = kindle_store.link(jellyfin_id, addr)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not ok:
        raise HTTPException(status_code=400, detail="Address must end in @kindle.com")
    logger.info("Kindle linked for jellyfin_id=%s", jellyfin_id)
    links = kindle_store.get_links(jellyfin_id)
    return JSONResponse({
        "success": True,
        "kindle_email": kindle_store.get_email(jellyfin_id) or "",
        "kindle_emails": links,
        "destinations": reading_destinations.list_destinations(jellyfin_id),
    })


@router.get("/kindle/status")
async def kindle_status(req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    links = kindle_store.get_links(jellyfin_id)
    return JSONResponse({
        "linked": bool(links),
        "kindle_email": kindle_store.get_email(jellyfin_id) or "",
        "kindle_emails": links,
        "destinations": reading_destinations.list_destinations(jellyfin_id),
        "sender_email": kindle_service.sender_email(),
        "configured": kindle_service.is_configured(),
    })


@router.delete("/kindle/link")
async def kindle_unlink(req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    addr = ""
    try:
        body = await req.json()
        addr = (body.get("kindle_email") or body.get("email") or "").strip()
    except Exception:
        addr = ""
    kindle_store.unlink(jellyfin_id, addr)
    logger.info("Kindle unlinked for jellyfin_id=%s", jellyfin_id)
    return JSONResponse({
        "success": True,
        "kindle_email": kindle_store.get_email(jellyfin_id) or "",
        "kindle_emails": kindle_store.get_links(jellyfin_id),
        "destinations": reading_destinations.list_destinations(jellyfin_id),
    })


@router.get("/reading-destinations")
async def reading_destinations_status(req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    return JSONResponse({
        "destinations": reading_destinations.list_destinations(jellyfin_id),
        "kindle_configured": kindle_service.is_configured(),
        "kindle_sender_email": kindle_service.sender_email(),
        "kobo_provider": kobo_delivery.provider_status(),
        "kobo_supported_methods": ["dropbox", "manual"],
    })


@router.post("/reading-destinations")
async def reading_destination_add(req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    try:
        body = await req.json()
        dest = reading_destinations.add_destination(jellyfin_id, body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    logger.info("Reading destination added for jellyfin_id=%s platform=%s method=%s", jellyfin_id, dest.get("platform"), dest.get("delivery_method"))
    return JSONResponse({"destination": dest, "destinations": reading_destinations.list_destinations(jellyfin_id)})


@router.patch("/reading-destinations/{dest_id}")
async def reading_destination_update(dest_id: str, req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    try:
        body = await req.json()
        dest = reading_destinations.update_destination(jellyfin_id, dest_id, body)
    except KeyError:
        raise HTTPException(status_code=404, detail="Destination not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return JSONResponse({"destination": dest, "destinations": reading_destinations.list_destinations(jellyfin_id)})


@router.delete("/reading-destinations/{dest_id}")
async def reading_destination_delete(dest_id: str, req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    if not reading_destinations.delete_destination(jellyfin_id, dest_id):
        raise HTTPException(status_code=404, detail="Destination not found")
    return JSONResponse({"success": True, "destinations": reading_destinations.list_destinations(jellyfin_id)})


# ── Kobo (Dropbox) provider connect / test / disconnect ──────────────────────
def _require_kobo_dropbox(jellyfin_id: str, dest_id: str) -> dict:
    dest = reading_destinations.get_destination(jellyfin_id, dest_id)
    if not dest:
        raise HTTPException(status_code=404, detail="Device not found")
    if dest.get("platform") != "kobo" or dest.get("delivery_method") != "dropbox":
        raise HTTPException(status_code=400, detail="This device does not use Dropbox delivery")
    return dest


@router.get("/ereaders/kobo/provider-status")
async def kobo_provider_status(req: Request):
    _require_jellyfin_id(req)
    return JSONResponse(kobo_delivery.provider_status())


@router.post("/ereaders/kobo/{dest_id}/connect")
async def kobo_connect(dest_id: str, req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    _require_kobo_dropbox(jellyfin_id, dest_id)
    try:
        flow = kobo_delivery.start_oauth(jellyfin_id, dest_id)
    except ValueError as e:
        raise HTTPException(status_code=503, detail=str(e))
    logger.info("Kobo connect started jellyfin_id=%s dest=%s", jellyfin_id, dest_id)
    return JSONResponse({"authorize_url": flow["authorize_url"]})


@router.get("/ereaders/kobo/callback")
async def kobo_callback(req: Request):
    """Dropbox redirects the browser here (no auth header). The signed state
    carries the owning user + device; we validate it before storing tokens."""
    params = req.query_params
    error = params.get("error_description") or params.get("error") or ""
    code = params.get("code") or ""
    state = params.get("state") or ""
    if error:
        return _kobo_callback_page(False, "Dropbox connection was cancelled.")
    try:
        await kobo_delivery.complete_oauth(state, code)
    except ValueError as e:
        return _kobo_callback_page(False, str(e))
    except Exception:
        return _kobo_callback_page(False, "Could not complete the Dropbox connection.")
    return _kobo_callback_page(True, "Your Kobo is connected to Dropbox. You can close this tab.")


def _kobo_callback_page(ok: bool, message: str) -> HTMLResponse:
    safe = html.escape(message)
    color = "#34c759" if ok else "#ff453a"
    body = f"""<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiMedia — Kobo</title>
<style>body{{font-family:-apple-system,system-ui,sans-serif;background:#0b0b0d;color:#f2f2f7;
display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}}
.card{{max-width:380px;padding:28px;border-radius:18px;background:#1c1c1e;text-align:center}}
.dot{{width:46px;height:46px;border-radius:50%;background:{color};margin:0 auto 16px}}
a{{color:#0a84ff}}</style></head>
<body><div class="card"><div class="dot"></div><h2>{'Connected' if ok else 'Connection failed'}</h2>
<p>{safe}</p><p><a href="/?settings=ereaders">Back to PiMedia</a></p></div>
<script>try{{if({'true' if ok else 'false'}&&window.opener){{window.opener.postMessage('kobo-connected','*');}}}}catch(e){{}}</script>
</body></html>"""
    return HTMLResponse(content=body)


@router.post("/ereaders/kobo/{dest_id}/test")
async def kobo_test(dest_id: str, req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    dest = _require_kobo_dropbox(jellyfin_id, dest_id)
    try:
        result = await kobo_delivery.test_connection(jellyfin_id, dest)
        reading_destinations.record_connection(jellyfin_id, dest_id, "")
        return JSONResponse({"ok": True, "account_name": result.get("account_name") or ""})
    except kobo_delivery.KoboDeliveryError as e:
        reading_destinations.record_connection(jellyfin_id, dest_id, str(e))
        reconnect = isinstance(e, (kobo_delivery.KoboCredentialsExpired, kobo_delivery.KoboNotConnected))
        raise HTTPException(status_code=400, detail=str(e), headers={"X-Reconnect": "1" if reconnect else "0"})


@router.post("/ereaders/kobo/{dest_id}/disconnect")
async def kobo_disconnect(dest_id: str, req: Request):
    jellyfin_id = _require_jellyfin_id(req)
    _require_kobo_dropbox(jellyfin_id, dest_id)
    kobo_delivery.disconnect(jellyfin_id, dest_id)
    reading_destinations.record_connection(jellyfin_id, dest_id, "")
    logger.info("Kobo disconnected jellyfin_id=%s dest=%s", jellyfin_id, dest_id)
    return JSONResponse({"success": True, "destinations": reading_destinations.list_destinations(jellyfin_id)})
