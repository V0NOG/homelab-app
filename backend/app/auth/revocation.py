"""Server-side revocation for PiMedia's otherwise stateless JWTs.

Two kinds of entry, kept in one small JSON file under _system:
- "jti": single tokens ended by logout, kept until they would have expired.
- "users": a per-username cutoff; tokens issued before it stop working. It is
  bumped when an admin disables, deletes or resets the password of a user.
"""
import json
import logging
import threading
import time
from pathlib import Path

from app.config import get_settings

logger = logging.getLogger("auth.revocation")
_lock = threading.Lock()
_cache: dict = {"path": None, "mtime": None, "data": {"jti": {}, "users": {}}}


def _path() -> Path:
    return Path(get_settings().app_user_data_dir) / "_system" / "revoked_tokens.json"


def _load() -> dict:
    path = _path()
    try:
        mtime = path.stat().st_mtime_ns
    except FileNotFoundError:
        return {"jti": {}, "users": {}}
    if _cache["path"] == path and _cache["mtime"] == mtime:
        return _cache["data"]
    try:
        raw = json.loads(path.read_text())
        data = {
            "jti": {str(k): float(v) for k, v in (raw.get("jti") or {}).items()},
            "users": {str(k): float(v) for k, v in (raw.get("users") or {}).items()},
        }
    except (OSError, ValueError, AttributeError, TypeError):
        logger.warning("Ignoring unreadable token revocation file")
        data = {"jti": {}, "users": {}}
    _cache.update(path=path, mtime=mtime, data=data)
    return data


def _save(data: dict) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, sort_keys=True))
    tmp.replace(path)


def is_revoked(claims: dict) -> bool:
    data = _load()
    jti = str(claims.get("jti") or "")
    if jti and jti in data["jti"]:
        return True
    cutoff = data["users"].get(str(claims.get("sub") or "").casefold())
    return cutoff is not None and float(claims.get("iat") or 0) <= cutoff


def revoke_token(claims: dict) -> None:
    jti = str(claims.get("jti") or "")
    if not jti:
        return
    now = time.time()
    with _lock:
        data = _load()
        jtis = {k: v for k, v in data["jti"].items() if v > now}
        jtis[jti] = float(claims.get("exp") or now + 86400)
        _save({"jti": jtis, "users": data["users"]})


def revoke_user(username: str) -> None:
    username = (username or "").strip().casefold()
    if not username:
        return
    with _lock:
        data = _load()
        users = dict(data["users"])
        users[username] = time.time()
        _save({"jti": data["jti"], "users": users})
    logger.info("revoked existing sessions for user=%s", username)
