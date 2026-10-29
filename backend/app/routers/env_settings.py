"""Settings → Environment: view and override PiMedia's environment keys.

Admin-only. Secret values are masked unless explicitly revealed one at a time.
Saved values go to an overrides file (see app.config) and take effect after
PiMedia restarts; the restart endpoint exits the process so Docker's restart
policy brings it back with the new values.
"""
import json
import logging
import os
import signal
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ValidationError

from app.config import (
    ENV_OVERRIDE_LOCKED,
    Settings,
    env_overrides_path,
    get_settings,
    is_setup_only,
    load_env_overrides,
    setup_complete,
    setup_marker_path,
    setup_pending_path,
)
from app.routers.admin import _rate_limit, _require_verified_admin

logger = logging.getLogger("routers.env_settings")
router = APIRouter()

_SECRET_MARKERS = ("secret", "password", "pass", "token", "api_key", "apikey")
_MASK = "••••••••"

# First matching prefix wins; order matters (navidrome_admin before navidrome).
_GROUPS: list[tuple[str, str]] = [
    ("jwt_", "Security"),
    ("torrent_api_key", "Security"),
    ("cors_", "Security"),
    ("enable_docs", "Security"),
    ("jellyfin_", "Jellyfin"),
    ("navidrome_", "Navidrome"),
    ("audiobookshelf_", "Audiobookshelf"),
    ("immich_", "Immich"),
    ("workout_", "OctaRep"),
    ("transmission_", "Transmission"),
    ("tmdb_", "Metadata"),
    ("google_books_", "Metadata"),
    ("lastfm_", "Music"),
    ("listenbrainz_", "Music"),
    ("music", "Music"),
    ("slskd_", "Music"),
    ("kindle_", "Kindle"),
    ("kobo_", "Kobo"),
    ("kepubify_", "Kobo"),
    ("manga_", "Manga"),
    ("audiobookbay_", "Books"),
]


def _group(name: str) -> str:
    for prefix, label in _GROUPS:
        if name.startswith(prefix):
            return label
    if name.endswith("_dir") or name.endswith("_root"):
        return "Paths"
    return "General"


def is_secret(name: str) -> bool:
    return any(marker in name for marker in _SECRET_MARKERS)


def _type_name(field) -> str:
    ann = field.annotation
    if ann is bool:
        return "bool"
    if ann in (int, float):
        return "number"
    if ann is Path:
        return "path"
    return "text"


def _display(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _source(name: str, overrides: dict[str, str]) -> str:
    if name in overrides:
        return "override"
    if name.upper() in os.environ or name in os.environ:
        return "environment"
    return "default"


def _locked(name: str, finished: bool) -> bool:
    return name in ENV_OVERRIDE_LOCKED or (finished and is_setup_only(name))


def _entries(reveal: Optional[str] = None) -> list[dict]:
    current = get_settings()
    overrides = load_env_overrides()
    finished = setup_complete()
    out = []
    for name, field in Settings.model_fields.items():
        value = _display(getattr(current, name))
        secret = is_secret(name)
        out.append({
            "key": name.upper(),
            "group": _group(name),
            "type": _type_name(field),
            "secret": secret,
            "set": bool(value),
            "value": _MASK if (secret and value and name != reveal) else value,
            "default": "" if secret else _display(field.default),
            "source": _source(name, overrides),
            "locked": _locked(name, finished),
        })
    return out


class EnvUpdate(BaseModel):
    # KEY -> new value, or null to drop the override and fall back to the
    # environment/default.
    values: dict[str, Optional[str]]


@router.get("/api/v1/admin/env")
async def list_env(_: dict = Depends(_require_verified_admin)):
    return {
        "items": _entries(),
        "overrides_file": str(env_overrides_path()),
        "pending_restart": _pending_restart(),
        "setup_complete": setup_complete(),
    }


@router.get("/api/v1/admin/env/{key}/reveal")
async def reveal_env(key: str, req: Request, _: dict = Depends(_require_verified_admin)):
    _rate_limit(req)
    name = key.lower()
    if name not in Settings.model_fields:
        raise HTTPException(status_code=404, detail="Unknown setting")
    item = next(e for e in _entries(reveal=name) if e["key"] == key.upper())
    logger.info("env value revealed key=%s", key.upper())
    return {"key": item["key"], "value": item["value"]}


def save_overrides(values: dict[str, Optional[str]]) -> None:
    """Validate and persist KEY -> value overrides (None drops one).

    Raises ValueError with a user-facing message; nothing is written then.
    """
    overrides = load_env_overrides()
    finished = setup_complete()
    for key, value in values.items():
        name = key.lower()
        if name not in Settings.model_fields:
            raise ValueError(f"Unknown setting {key}")
        if _locked(name, finished):
            raise ValueError(f"{key.upper()} can only be changed in the host environment")
        if value is None:
            overrides.pop(name, None)
        else:
            overrides[name] = value.strip()
    try:
        Settings(**overrides)
    except ValidationError as exc:
        first = exc.errors()[0]
        field = str(first.get("loc", ["?"])[0]).upper()
        raise ValueError(f"{field}: {first.get('msg', 'invalid value')}")

    path = env_overrides_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(overrides, indent=2, sort_keys=True))
    os.chmod(tmp, 0o600)
    tmp.replace(path)
    get_settings.cache_clear()
    _mark_pending_restart()
    logger.info("env overrides updated keys=%s", ",".join(k.upper() for k in values))


@router.put("/api/v1/admin/env")
async def update_env(body: EnvUpdate, req: Request, _: dict = Depends(_require_verified_admin)):
    _rate_limit(req)
    try:
        save_overrides(body.values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "items": _entries(), "pending_restart": True}


@router.post("/api/v1/admin/env/finish-setup")
async def finish_setup(req: Request, _: dict = Depends(_require_verified_admin)):
    """Lock service URLs and media paths from the UI from now on."""
    _rate_limit(req)
    marker = setup_marker_path()
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(f"{int(time.time())}\n")
    setup_pending_path().unlink(missing_ok=True)
    logger.info("setup marked complete; service URLs and paths are now host-only")
    return {"ok": True, "setup_complete": True, "items": _entries()}


_RESTART_GRACE_SECONDS = 4.0
_restart_state = {"pending": False}


def _mark_pending_restart() -> None:
    _restart_state["pending"] = True


def _pending_restart() -> bool:
    return _restart_state["pending"]


@router.post("/api/v1/admin/env/restart")
async def restart(req: Request, _: dict = Depends(_require_verified_admin)):
    _rate_limit(req)
    logger.warning("restart requested from Settings → Environment")
    schedule_restart()
    return {"ok": True, "restarting": True}


def schedule_restart() -> None:
    """Exit shortly so Docker's restart policy brings PiMedia back."""

    def _stop() -> None:
        time.sleep(1.0)
        os.kill(os.getpid(), signal.SIGTERM)
        # Uvicorn's graceful shutdown waits on open event streams, which never
        # close on their own; give lifespan cleanup a moment, then exit hard.
        time.sleep(_RESTART_GRACE_SECONDS)
        os._exit(0)

    threading.Thread(target=_stop, daemon=True).start()
