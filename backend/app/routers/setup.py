"""First-run setup wizard API.

Open only while setup is unfinished. The one-time setup code (see
services.setup_wizard) buys a short setup session; every other endpoint needs
that session. Finishing setup locks service URLs and paths (see
routers.env_settings), deletes the code and restarts PiMedia.
"""
import logging
import threading
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.auth.deps import _extract_bearer
from app.auth.jwt import create_token, verify_token
from app.config import get_settings, setup_complete, setup_marker_path, setup_pending_path
from app.routers.env_settings import save_overrides, schedule_restart
from app.services import setup_wizard
from app.services.client_ip import client_ip

logger = logging.getLogger("routers.setup")
router = APIRouter(prefix="/api/v1/setup", tags=["setup"])

_SESSION_MINUTES = 120
_WINDOW_SEC = 300
_MAX_ATTEMPTS = 10
_attempts: dict[str, list[float]] = {}
_attempts_lock = threading.Lock()

# Optional keys the wizard's last step may set. Everything else waits for
# Settings → Environment, where an admin signs in properly.
_OPTION_KEYS = {"TMDB_API_KEY", "LASTFM_API_KEY", "GOOGLE_BOOKS_API_KEY", "KOBO_PUBLIC_BASE_URL"}


def _limit(req: Request) -> None:
    ip = client_ip(req)
    now = time.time()
    with _attempts_lock:
        hits = [t for t in _attempts.get(ip, []) if now - t < _WINDOW_SEC]
        if len(hits) >= _MAX_ATTEMPTS:
            _attempts[ip] = hits
            raise HTTPException(status_code=429, detail="Too many tries. Wait a few minutes and try again.")
        hits.append(now)
        _attempts[ip] = hits


def require_setup(req: Request) -> dict:
    if setup_complete():
        raise HTTPException(status_code=409, detail="PiMedia is already set up. Sign in instead.")
    token = _extract_bearer(req)
    claims = verify_token(token, scope="setup") if token else None
    if not claims:
        raise HTTPException(status_code=401, detail="Enter the setup code to continue")
    return claims


def _save(values: dict[str, Optional[str]]) -> None:
    try:
        save_overrides(values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


class CodeBody(BaseModel):
    code: str = Field(max_length=32)


class UrlBody(BaseModel):
    url: str = Field(max_length=512)


class AccountBody(BaseModel):
    url: str = Field(default="", max_length=512)
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=256)


class JellyfinBody(AccountBody):
    # Where the media folders live inside the Jellyfin container.
    media_path: str = Field(default="/media", max_length=512)
    create_libraries: bool = True


class OptionsBody(BaseModel):
    values: dict[str, Optional[str]]


@router.get("/status")
async def status():
    needs = not setup_complete()
    if needs:
        setup_wizard.ensure_setup_code()
    return {"needs_setup": needs}


@router.post("/session")
async def start_session(body: CodeBody, req: Request):
    if setup_complete():
        raise HTTPException(status_code=409, detail="PiMedia is already set up. Sign in instead.")
    _limit(req)
    if not get_settings().jwt_secret:
        raise HTTPException(status_code=503, detail="JWT_SECRET isn't set on the server. Re-run the installer.")
    if not setup_wizard.check_setup_code(body.code):
        logger.warning("wrong setup code from %s", client_ip(req))
        raise HTTPException(status_code=403, detail="That setup code isn't right")
    token = create_token({"sub": "setup", "scope": "setup"}, expire_minutes=_SESSION_MINUTES)
    return {"token": token, "expires_in": _SESSION_MINUTES * 60}


@router.get("/services")
async def services(_: dict = Depends(require_setup)):
    return await setup_wizard.service_overview()


@router.post("/jellyfin/probe")
async def jellyfin_probe(body: UrlBody, _: dict = Depends(require_setup)):
    return await setup_wizard.probe_jellyfin(body.url)


@router.post("/jellyfin")
async def jellyfin_connect(body: JellyfinBody, _: dict = Depends(require_setup)):
    url = body.url or get_settings().jellyfin_url
    try:
        result = await setup_wizard.connect_jellyfin(url, body.username.strip(), body.password,
                                                     body.media_path, body.create_libraries)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _save({"JELLYFIN_URL": result["url"], "JELLYFIN_API_KEY": result["api_key"]})
    setup_wizard.save_progress(jellyfin_done=True, username=body.username.strip(),
                               libraries_added=result["libraries_added"])
    logger.info("setup: jellyfin connected created_admin=%s", result["created_admin"])
    return {**{k: v for k, v in result.items() if k != "api_key"}, "bundled": setup_wizard._is_bundled(result["url"])}


@router.post("/navidrome")
async def navidrome_connect(body: AccountBody, _: dict = Depends(require_setup)):
    url = body.url or get_settings().navidrome_url
    if not url:
        raise HTTPException(status_code=400, detail="Enter Navidrome's address")
    try:
        result = await setup_wizard.connect_navidrome(url, body.username.strip(), body.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Couldn't reach Navidrome ({type(exc).__name__})")
    user = body.username.strip()
    setup_wizard.save_progress(navidrome_done=True)
    _save({"NAVIDROME_URL": result["url"], "NAVIDROME_USER": user, "NAVIDROME_PASSWORD": body.password,
           "NAVIDROME_ADMIN_USERNAME": user, "NAVIDROME_ADMIN_PASSWORD": body.password})
    return result


@router.post("/audiobookshelf")
async def audiobookshelf_connect(body: AccountBody, _: dict = Depends(require_setup)):
    url = body.url or get_settings().audiobookshelf_url
    if not url:
        raise HTTPException(status_code=400, detail="Enter Audiobookshelf's address")
    try:
        result = await setup_wizard.connect_audiobookshelf(url, body.username.strip(), body.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Couldn't reach Audiobookshelf ({type(exc).__name__})")
    setup_wizard.save_progress(audiobookshelf_done=True)
    _save({"AUDIOBOOKSHELF_URL": result["url"], "AUDIOBOOKSHELF_API_TOKEN": result["api_token"],
           "AUDIOBOOKSHELF_LIBRARY_ID": result["library_id"]})
    return {k: v for k, v in result.items() if k != "api_token"}


@router.put("/options")
async def options(body: OptionsBody, _: dict = Depends(require_setup)):
    bad = [k for k in body.values if k.upper() not in _OPTION_KEYS]
    if bad:
        raise HTTPException(status_code=400, detail=f"{bad[0].upper()} is set in Settings → Environment after setup")
    _save({k.upper(): (v or None) for k, v in body.values.items()})
    return {"ok": True}


@router.post("/finish")
async def finish(_: dict = Depends(require_setup)):
    s = get_settings()
    if not (s.jellyfin_url and s.jellyfin_api_key):
        raise HTTPException(status_code=400, detail="Connect Jellyfin first. It's how everyone signs in.")
    marker = setup_marker_path()
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(f"{int(time.time())}\n")
    setup_pending_path().unlink(missing_ok=True)
    setup_wizard.clear_setup_code()
    logger.info("first-run setup finished; restarting")
    schedule_restart()
    return {"ok": True, "restarting": True}
