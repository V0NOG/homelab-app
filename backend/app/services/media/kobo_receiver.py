"""
Send2Ereader-style Kobo delivery — PiMedia-native implementation.

Inspired by daniel-j/send2ereader (MIT, https://github.com/daniel-j/send2ereader
and the public demo at https://send.djazz.se). PiMedia does NOT use the public
service and does NOT copy its code; this is an independent re-implementation of
the same simple interaction pattern, adapted so the *sender* is an authenticated
PiMedia user choosing one of their named, persistently-paired Kobo devices.

Protocol
--------
* The Kobo's built-in browser opens /kobo and becomes a "receiver session"
  identified by a high-entropy session token (cookie `kobo_rx`).
* A short, human pairing code is shown on the Kobo. In PiMedia the user enters
  that code once to create a named device; pairing mints a persistent
  `receiver_token` (cookie `kobo_device`) so the Kobo reconnects automatically
  on later visits — no code needed again.
* "Send to Kobo" publishes a temporary transfer bound to the device. The
  receiver page polls and shows a tap-to-download link. The file is deleted
  after download or when its short TTL expires.

Security
--------
* The session token and the persistent receiver token are the real boundary
  (high entropy). The 4–6 char pairing code is short-lived, single-use and
  rate-limited, never the sole boundary.
* A download requires the requesting session to own the transfer's device.
* Transfers carry random ids, an owner, a TTL, a size cap and a sanitised
  filename. Internal paths are never exposed to the browser/API.

All session/transfer state is in-memory and ephemeral (rebuilt as Kobos
reconnect); only the named device records persist (see auth.kobo_store).
"""
from __future__ import annotations

import logging
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Optional

from app.auth import kobo_store
from app.config import get_settings
from app.services.media import kepubify

logger = logging.getLogger("services.media.kobo_receiver")

# Unambiguous code alphabet (no 0/O/1/I) and length.
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_CODE_LEN = 6
_FORBIDDEN_FN = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

_MIME = {
    ".epub": "application/epub+zip",
    ".kepub": "application/epub+zip",
    ".pdf": "application/pdf",
    ".mobi": "application/x-mobipocket-ebook",
    ".azw3": "application/vnd.amazon.ebook",
    ".txt": "text/plain",
    ".cbz": "application/vnd.comicbook+zip",
}

_lock = threading.Lock()
_sessions: dict[str, dict[str, Any]] = {}     # token -> session
_code_index: dict[str, str] = {}              # code -> token (pairable only)
_transfers: dict[str, dict[str, Any]] = {}    # transfer_id -> paired transfer
_friend_transfers: dict[str, dict[str, Any]] = {}  # friend_id -> one-time public transfer
_pair_attempts: dict[str, list[float]] = {}   # ip -> timestamps
_friend_creates: dict[str, list[float]] = {}  # sender -> timestamps

_PAIR_WINDOW = 300
_PAIR_MAX = 15


# ── helpers ──────────────────────────────────────────────────────────────────
def _now() -> float:
    return time.time()


def _code_ttl() -> int:
    return max(60, int(get_settings().kobo_receiver_code_ttl_seconds or 1800))


def _transfer_ttl() -> int:
    return max(60, int(get_settings().kobo_transfer_ttl_seconds or 1800))


def _friend_ttl() -> int:
    return max(60, int(get_settings().kobo_friend_link_ttl_seconds or get_settings().kobo_transfer_ttl_seconds or 1800))


def _transfer_root() -> Path:
    return get_settings().app_user_data_dir / "kobo_transfers"


def _gen_code() -> str:
    for _ in range(50):
        code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LEN))
        if code not in _code_index:
            return code
    # Extremely unlikely; widen with a random suffix.
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LEN + 2))


def _safe_filename(title: str, ext: str) -> str:
    name = _FORBIDDEN_FN.sub(" ", (title or "book").strip())
    name = " ".join(name.split()).strip(" .")[:140] or "book"
    ext = ext if ext.startswith(".") else f".{ext}"
    low = name.lower()
    if low.endswith(ext.lower()):
        return name
    if ext == ".epub" and low.endswith(".kepub.epub"):
        return name
    return f"{name}{ext}"


def _mime_for(filename: str) -> str:
    low = filename.lower()
    if low.endswith(".kepub.epub") or low.endswith(".epub"):
        return "application/epub+zip"
    return _MIME.get(Path(filename).suffix.lower(), "application/octet-stream")


def _delete_temp(transfer: dict[str, Any]) -> None:
    if not transfer.get("temp"):
        return
    try:
        p = Path(transfer["file_path"])
        if p.exists():
            p.unlink()
        # Remove the per-transfer dir if now empty.
        parent = p.parent
        if parent.name == transfer["id"] and parent.parent == _transfer_root():
            try:
                parent.rmdir()
            except OSError:
                pass
    except Exception:
        pass


def _prune_locked() -> None:
    now = _now()
    # Expire sessions.
    for token in [t for t, s in _sessions.items() if s["expires"] < now]:
        s = _sessions.pop(token, None)
        if s and s.get("code"):
            _code_index.pop(s["code"], None)
    # Expire / clean transfers (expired, or downloaded a while ago).
    for tid in [t for t, tr in _transfers.items()
                if tr["expires"] < now or (tr.get("downloaded_at") and now - tr["downloaded_at"] > 30)]:
        tr = _transfers.pop(tid, None)
        if tr:
            _delete_temp(tr)
    for fid in [f for f, tr in _friend_transfers.items()
                if tr["expires"] < now or tr.get("revoked") or (tr.get("downloaded_at") and now - tr["downloaded_at"] > 30)]:
        tr = _friend_transfers.pop(fid, None)
        if tr:
            _delete_temp(tr)


def _public_transfer(tr: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": tr["id"],
        "filename": tr["filename"],
        "size": tr["size"],
        "url": f"/kobo/download/{tr['id']}",
        "downloaded": bool(tr.get("downloaded_at")),
    }


def _friend_rate_ok(owner: str) -> bool:
    settings = get_settings()
    window = max(60, int(settings.kobo_friend_create_window_seconds or 300))
    limit = max(1, int(settings.kobo_friend_create_limit or 12))
    now = _now()
    hits = [t for t in _friend_creates.get(owner, []) if now - t < window]
    hits.append(now)
    _friend_creates[owner] = hits
    return len(hits) <= limit


# ── sessions ─────────────────────────────────────────────────────────────────
def create_session(user_id: str = "", device_id: str = "") -> dict[str, Any]:
    """Create a new receiver session. Unpaired sessions get a pairing code."""
    with _lock:
        _prune_locked()
        token = secrets.token_urlsafe(32)
        code = "" if (user_id and device_id) else _gen_code()
        sess = {
            "token": token,
            "code": code,
            "user_id": user_id or "",
            "device_id": device_id or "",
            "created": _now(),
            "expires": _now() + _code_ttl(),
            "last_seen": _now(),
        }
        _sessions[token] = sess
        if code:
            _code_index[code] = token
        return dict(sess)


def get_session(token: str) -> Optional[dict[str, Any]]:
    with _lock:
        _prune_locked()
        s = _sessions.get(token or "")
        return dict(s) if s else None


def touch(token: str) -> Optional[dict[str, Any]]:
    """Mark a session alive and extend its TTL. Returns the session copy."""
    with _lock:
        _prune_locked()
        s = _sessions.get(token or "")
        if not s:
            return None
        s["last_seen"] = _now()
        s["expires"] = _now() + _code_ttl()
        if s.get("device_id"):
            try:
                kobo_store.touch_last_seen(s["user_id"], s["device_id"])
            except Exception:
                pass
        return dict(s)


def regenerate_code(token: str) -> Optional[str]:
    with _lock:
        _prune_locked()
        s = _sessions.get(token or "")
        if not s:
            return None
        if s.get("code"):
            _code_index.pop(s["code"], None)
        code = _gen_code()
        s["code"] = code
        s["expires"] = _now() + _code_ttl()
        _code_index[code] = token
        return code


def ensure_session_for_device(user_id: str, device_id: str) -> dict[str, Any]:
    """Return an active session bound to (user, device), creating one if the
    Kobo reconnected via its persistent device token."""
    with _lock:
        _prune_locked()
        for s in _sessions.values():
            if s.get("user_id") == user_id and s.get("device_id") == device_id:
                s["last_seen"] = _now()
                s["expires"] = _now() + _code_ttl()
                return dict(s)
    return create_session(user_id=user_id, device_id=device_id)


def device_online(user_id: str, device_id: str) -> bool:
    with _lock:
        _prune_locked()
        now = _now()
        for s in _sessions.values():
            if s.get("user_id") == user_id and s.get("device_id") == device_id and s["expires"] >= now:
                # "Online" = polled within the last ~20s.
                return (now - s["last_seen"]) < 25
        return False


def _rate_ok(ip: str) -> bool:
    now = _now()
    hits = [t for t in _pair_attempts.get(ip, []) if now - t < _PAIR_WINDOW]
    hits.append(now)
    _pair_attempts[ip] = hits
    return len(hits) <= _PAIR_MAX


def claim_code(code: str, ip: str) -> str:
    """Find a pairable session by code and consume the code (one-time).

    Returns the session token. Raises ValueError on bad/expired code or when
    the per-IP attempt rate is exceeded."""
    code = (code or "").strip().upper()
    with _lock:
        _prune_locked()
        if not _rate_ok(ip):
            raise ValueError("Too many pairing attempts — wait a few minutes and try again")
        token = _code_index.get(code)
        sess = _sessions.get(token or "")
        if not token or not sess or sess.get("device_id"):
            raise ValueError("That code is not valid. Re-open the receiver page on your Kobo for a fresh code.")
        # One-time: consume the code.
        _code_index.pop(code, None)
        sess["code"] = ""
        return token


def bind_session(token: str, user_id: str, device_id: str) -> None:
    with _lock:
        s = _sessions.get(token or "")
        if s:
            s["user_id"] = user_id
            s["device_id"] = device_id
            s["last_seen"] = _now()
            s["expires"] = _now() + _code_ttl()


# ── publishing transfers ─────────────────────────────────────────────────────
async def publish_to_device(jellyfin_id: str, device: dict[str, Any], src_path: Path,
                            title: str = "", kepubify: bool = False) -> dict[str, Any]:
    """Prepare a book (optionally kepubify) and publish a temporary transfer to
    the device. Returns {state: 'ready'|'waiting', transfer_id, filename}.

    'ready' means a receiver session is currently online; 'waiting' means the
    transfer is held (up to the TTL) until the Kobo opens its receiver page.
    Raises on real errors (file too large, conversion failure)."""
    settings = get_settings()
    device_id = device.get("id") or ""
    if not src_path.is_file():
        raise KoboReceiverError("Book file not found")

    file_path = src_path
    temp = False
    if kepubify and src_path.suffix.lower() == ".epub":
        out_dir = _transfer_root() / secrets.token_hex(8)
        converted = await _kepubify_module().convert(src_path, out_dir)
        file_path = converted
        temp = True

    size = file_path.stat().st_size
    max_bytes = int(settings.kobo_max_transfer_bytes or (200 * 1024 * 1024))
    if size > max_bytes:
        if temp:
            _delete_temp({"temp": True, "file_path": str(file_path), "id": file_path.parent.name})
        raise KoboTransferTooLarge(f"File is too large for Kobo transfer ({size // (1024*1024)} MB)")

    ext = ".kepub.epub" if file_path.name.lower().endswith(".kepub.epub") else file_path.suffix.lower()
    filename = _safe_filename(title or src_path.stem, ext)
    transfer_id = secrets.token_urlsafe(18)
    with _lock:
        _prune_locked()
        _transfers[transfer_id] = {
            "id": transfer_id,
            "user_id": jellyfin_id,
            "device_id": device_id,
            "file_path": str(file_path),
            "filename": filename,
            "mime": _mime_for(filename),
            "size": size,
            "created": _now(),
            "expires": _now() + _transfer_ttl(),
            "downloaded_at": None,
            "temp": temp,
        }
    state = "ready" if device_online(jellyfin_id, device_id) else "waiting"
    logger.info("kobo publish user=%s dev=%s state=%s size=%d kepub=%s", jellyfin_id, device_id, state, size, temp)
    return {"state": state, "transfer_id": transfer_id, "filename": filename}


async def publish_to_friend(jellyfin_id: str, src_path: Path, title: str = "",
                            kepubify: bool = False) -> dict[str, Any]:
    """Create a one-time public Kobo transfer. The high-entropy URL token is
    the real secret; the short display code is only a human reference for the
    sender/recipient. No PiMedia login is required to open the receiver page."""
    settings = get_settings()
    if not _friend_rate_ok(jellyfin_id or "anonymous"):
        raise KoboReceiverError("Too many Kobo friend links. Wait a few minutes and try again.")
    if not src_path.is_file():
        raise KoboReceiverError("Book file not found")

    file_path = src_path
    temp = False
    if kepubify and src_path.suffix.lower() == ".epub":
        out_dir = _transfer_root() / secrets.token_hex(8)
        converted = await _kepubify_module().convert(src_path, out_dir)
        file_path = converted
        temp = True

    size = file_path.stat().st_size
    max_bytes = int(settings.kobo_max_transfer_bytes or (200 * 1024 * 1024))
    if size > max_bytes:
        if temp:
            _delete_temp({"temp": True, "file_path": str(file_path), "id": file_path.parent.name})
        raise KoboTransferTooLarge(f"File is too large for Kobo transfer ({size // (1024*1024)} MB)")

    ext = ".kepub.epub" if file_path.name.lower().endswith(".kepub.epub") else file_path.suffix.lower()
    filename = _safe_filename(title or src_path.stem, ext)
    friend_id = secrets.token_urlsafe(18)
    token = secrets.token_urlsafe(32)
    code = _gen_code()
    now = _now()
    with _lock:
        _prune_locked()
        _friend_transfers[friend_id] = {
            "id": friend_id,
            "token": token,
            "code": code,
            "user_id": jellyfin_id,
            "file_path": str(file_path),
            "filename": filename,
            "title": title or src_path.stem,
            "mime": _mime_for(filename),
            "size": size,
            "created": now,
            "expires": now + _friend_ttl(),
            "opened_at": None,
            "downloaded_at": None,
            "revoked": False,
            "download_count": 0,
            "temp": temp,
        }
    logger.info("kobo friend transfer created user=%s transfer=%s size=%d kepub=%s", jellyfin_id, friend_id, size, temp)
    return friend_status(friend_id, jellyfin_id, include_secret=True)


def friend_status(friend_id: str, jellyfin_id: str = "", include_secret: bool = False) -> dict[str, Any]:
    with _lock:
        _prune_locked()
        tr = _friend_transfers.get(friend_id or "")
        if not tr:
            raise KoboReceiverError("This Kobo link has expired")
        if jellyfin_id and tr.get("user_id") != jellyfin_id:
            raise KoboForbidden("Not allowed")
        now = _now()
        state = "revoked" if tr.get("revoked") else (
            "downloaded" if tr.get("downloaded_at") else (
                "expired" if tr["expires"] < now else (
                    "opened" if tr.get("opened_at") else "waiting"
                )
            )
        )
        out = {
            "id": tr["id"],
            "code": tr.get("code") or "",
            "filename": tr["filename"],
            "title": tr.get("title") or tr["filename"],
            "size": tr["size"],
            "state": state,
            "expires_at": tr["expires"],
            "expires_in": max(0, int(tr["expires"] - now)),
            "opened_at": tr.get("opened_at"),
            "downloaded_at": tr.get("downloaded_at"),
        }
        if include_secret:
            out["token"] = tr["token"]
        return out


def open_friend(friend_id: str, token: str) -> dict[str, Any]:
    with _lock:
        _prune_locked()
        tr = _friend_transfers.get(friend_id or "")
        if not tr or tr.get("revoked") or tr["expires"] < _now():
            raise KoboReceiverError("This Kobo link has expired")
        if not secrets.compare_digest(str(token or ""), str(tr.get("token") or "")):
            raise KoboForbidden("Not allowed")
        tr["opened_at"] = tr.get("opened_at") or _now()
        return dict(tr)


def authorize_friend_download(friend_id: str, token: str) -> dict[str, Any]:
    tr = open_friend(friend_id, token)
    with _lock:
        if get_settings().kobo_friend_one_download and int(tr.get("download_count") or 0) >= 1:
            raise KoboReceiverError("This Kobo link was already used")
        return dict(tr)


def mark_friend_downloaded(friend_id: str) -> None:
    with _lock:
        tr = _friend_transfers.get(friend_id or "")
        if tr:
            tr["downloaded_at"] = tr.get("downloaded_at") or _now()
            tr["download_count"] = int(tr.get("download_count") or 0) + 1


def revoke_friend(friend_id: str, jellyfin_id: str) -> dict[str, Any]:
    with _lock:
        tr = _friend_transfers.get(friend_id or "")
        if not tr:
            raise KoboReceiverError("This Kobo link has expired")
        if tr.get("user_id") != jellyfin_id:
            raise KoboForbidden("Not allowed")
        tr["revoked"] = True
    return friend_status(friend_id, jellyfin_id)


def _kepubify_module():
    return kepubify


def pending_for_session(token: str) -> list[dict[str, Any]]:
    with _lock:
        _prune_locked()
        s = _sessions.get(token or "")
        if not s or not s.get("device_id"):
            return []
        uid, did = s["user_id"], s["device_id"]
        return [
            _public_transfer(tr) for tr in _transfers.values()
            if tr["user_id"] == uid and tr["device_id"] == did and not tr.get("downloaded_at")
        ]


def authorize_download(transfer_id: str, session_token: str) -> dict[str, Any]:
    """Return the transfer if the requesting session owns its device, else raise."""
    with _lock:
        _prune_locked()
        tr = _transfers.get(transfer_id or "")
        s = _sessions.get(session_token or "")
        if not tr:
            raise KoboReceiverError("This download has expired")
        if not s or s.get("user_id") != tr["user_id"] or s.get("device_id") != tr["device_id"]:
            raise KoboForbidden("Not allowed")
        return dict(tr)


def mark_downloaded(transfer_id: str) -> None:
    with _lock:
        tr = _transfers.get(transfer_id or "")
        if tr and not tr.get("downloaded_at"):
            tr["downloaded_at"] = _now()
            try:
                kobo_store.record_transfer(tr["user_id"], tr["device_id"], "Downloaded by Kobo")
            except Exception:
                pass


def transfer_state(transfer_id: str) -> str:
    with _lock:
        tr = _transfers.get(transfer_id or "")
        if not tr:
            return "expired"
        if tr.get("downloaded_at"):
            return "downloaded"
        if tr["expires"] < _now():
            return "expired"
        return "ready"


def cleanup() -> None:
    """Prune expired sessions/transfers and delete orphaned temp files."""
    with _lock:
        _prune_locked()
    root = _transfer_root()
    if not root.is_dir():
        return
    live = set()
    with _lock:
        for tr in _transfers.values():
            if tr.get("temp"):
                live.add(str(Path(tr["file_path"]).parent))
    for child in root.iterdir():
        try:
            if child.is_dir() and str(child) not in live:
                for f in child.iterdir():
                    f.unlink()
                child.rmdir()
        except Exception:
            pass


class KoboReceiverError(RuntimeError):
    """Generic, user-safe Kobo receiver failure."""


class KoboReceiverOffline(KoboReceiverError):
    """The device has no active receiver session (kept for callers)."""


class KoboForbidden(KoboReceiverError):
    """A session tried to access a transfer it does not own."""


class KoboTransferTooLarge(KoboReceiverError):
    """The prepared file exceeds the configured size cap."""
