"""Short-lived collaborative listening sessions.

The host explicitly shares only tracks in this session. No Navidrome
credentials, filesystem paths, or private library listings leave the server.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import math
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from app.config import get_settings
from app.services.media import navidrome as nav

_LOCK = asyncio.Lock()
_ID = re.compile(r"^[a-f0-9]{24}$")
_MAX_MEMBERS = 16
_MAX_QUEUE = 150
_LIFETIME = 8 * 3600
_DEVICE_TTL = 90
_IDLE_GRACE = 5 * 60
logger = logging.getLogger(__name__)


def identity(claims: dict) -> str:
    value = str(claims.get("jellyfin_id") or "")
    if not value:
        raise HTTPException(401, "Sign in to join a Jam")
    return value


def _path(session_id: str) -> Path:
    if not _ID.fullmatch(session_id):
        raise HTTPException(404, "Jam not found")
    return get_settings().app_user_data_dir / "jams" / f"{session_id}.json"


def _read(session_id: str) -> dict[str, Any]:
    try:
        session = json.loads(_path(session_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(404, "Jam not found")
    if session.get("closed") or time.time() >= float(session.get("expiresAt") or 0):
        raise HTTPException(410, "This Jam has ended")
    if _idle_transition(session):
        _save(session)
    if session.get("closed"):
        raise HTTPException(410, "This Jam ended after everyone disconnected")
    return session


def _save(session: dict[str, Any], *, publish: bool = True) -> None:
    path = _path(session["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = path.with_suffix(".tmp")
    with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
        json.dump(session, file, ensure_ascii=False)
    pending.replace(path)
    from app.services import events
    if publish:
        events.publish("jam.changed", {"sessionId": session["id"]})


def _member(session: dict, claims: dict) -> dict:
    member = next((row for row in session["members"] if row["id"] == identity(claims)), None)
    if not member:
        raise HTTPException(403, "Join this Jam before opening it")
    return member


def _host(session: dict, claims: dict) -> None:
    if session["hostId"] != identity(claims):
        raise HTTPException(403, "Only the host can do this")


def _connected_devices(session: dict) -> dict:
    return {key: row for key, row in session.get("devices", {}).items()
            if time.time() - row.get("lastSeen", 0) < _DEVICE_TTL
            and any(member["id"] == row["memberId"] for member in session["members"])}


def _idle_transition(session: dict) -> bool:
    now = time.time()
    devices = [row for row in session.get("devices", {}).values()
               if any(member["id"] == row["memberId"] for member in session["members"])]
    last_seen = max([float(session.get("lastPresenceAt") or session.get("createdAt") or
                           float(session.get("expiresAt", now + _LIFETIME)) - _LIFETIME)] +
                    [float(row.get("lastSeen", 0)) for row in devices])
    idle = now - last_seen
    if idle < _DEVICE_TTL:
        return False
    if idle >= _DEVICE_TTL + _IDLE_GRACE:
        session["closed"] = True
        session["playing"] = False
        session["revision"] += 1
        return True
    if not session.get("playing"):
        return False
    current = next((row for row in session.get("queue", []) if row["id"] == session.get("currentId")), {})
    observed = [row.get("playback", {}) for row in devices
                if row.get("playback", {}).get("entryId") == session.get("currentId") and
                row.get("playback", {}).get("state") in {"playing", "muted"} and
                isinstance(row.get("playback", {}).get("position"), (int, float))]
    if observed:
        position = max(observed, key=lambda report: report.get("reportedAt", 0))["position"]
    else:
        position = float(session.get("position", 0)) + max(0, last_seen - float(session.get("updatedAt", now)))
    duration = float(current.get("duration") or 0)
    session["position"] = min(duration, position) if duration > 0 else position
    session["updatedAt"] = now
    session["playing"] = False
    session["pausedForDisconnect"] = True
    session["revision"] += 1
    return True


async def idle_loop() -> None:
    while True:
        try:
            async with _LOCK:
                for path in (get_settings().app_user_data_dir / "jams").glob("*.json"):
                    try:
                        _read(path.stem)
                    except HTTPException:
                        pass  # Ended/expired rooms need no further work.
        except Exception:
            logger.exception("Jam idle sweep failed")
        await asyncio.sleep(30)


def _device_group(row: dict) -> tuple[str, str]:
    label = row["label"].split(" · ", 1)[0].strip()
    if label in {"Browser", "Computer"}:
        label = "Computer"
    return row["memberId"], label


def _device_preference_key(row: dict) -> str:
    return hashlib.sha256(json.dumps(_device_group(row)).encode()).hexdigest()[:24]


def _prefer_device(session: dict, device_id: str) -> None:
    row = session.get("devices", {}).get(device_id)
    if row:
        session.setdefault("deviceOutputs", {})[_device_preference_key(row)] = device_id


def _device_options(session: dict) -> list[dict]:
    groups = {}
    for device_id, row in _connected_devices(session).items():
        groups.setdefault(_device_group(row), []).append((device_id, row))
    options = []
    for (_, label), connections in groups.items():
        first = connections[0][1]
        preferred = session.get("deviceOutputs", {}).get(_device_preference_key(first))
        ids = [key for key, _ in connections]
        selected = session.get("outputDeviceId")
        representative = preferred if preferred in ids else selected if selected in ids else connections[0][0]
        now = time.time()
        def fresh_playback(row):
            report = row.get("playback", {})
            return (report.get("entryId") == session.get("currentId") and
                    report.get("outputRevision") == session.get("outputRevision", 0) and
                    now - report.get("reportedAt", 0) < 15)
        # A closed/reloaded tab can remain in the presence TTL. Prefer an
        # acknowledged playing connection, then one with prepared audio, rather
        # than handing sound to that ghost for the full 90-second TTL.
        playing = [(key, row) for key, row in connections if fresh_playback(row) and row["playback"]["state"] == "playing"]
        if playing:
            if representative not in [key for key, _ in playing]:
                representative = max(playing, key=lambda pair: pair[1]["playback"]["reportedAt"])[0]
        else:
            current = session["devices"][representative]
            status = current.get("playback", {})
            prepared = [(key, row) for key, row in connections if row.get("playback", {}).get("audioReady") and
                        row["playback"].get("state") not in {"blocked", "error"} and
                        now - row["playback"].get("reportedAt", 0) < 15]
            if prepared and (not status.get("audioReady") or status.get("state") in {"blocked", "error"} or
                             now - current.get("lastSeen", 0) >= 30):
                representative = max(prepared, key=lambda pair: pair[1]["playback"]["reportedAt"])[0]
        report = session["devices"][representative].get("playback", {})
        valid = (report.get("entryId") == session.get("currentId") and
                 report.get("outputRevision") == session.get("outputRevision", 0) and
                 time.time() - report.get("reportedAt", 0) < 30)
        options.append({"id": representative, "name": first["name"], "label": label,
                        "connectionIds": ids, "state": report.get("state", "connecting") if valid else "connecting",
                        "clientVersion": report.get("clientVersion", "")})
    return options


def _selected_output(session: dict, options: list[dict]) -> str:
    selected = session.get("outputDeviceId") or next(iter(session.get("listeners", {}).values()), "")
    old = session.get("devices", {}).get(selected)
    if old:
        for option in options:
            representative = session["devices"][option["id"]]
            if _device_group(representative) == _device_group(old):
                return option["id"]
    return selected


def _active_output_ids(session: dict, options: list[dict]) -> list[str]:
    if session.get("playOnAllDevices"):
        return [option["id"] for option in options]
    selected = _selected_output(session, options)
    return [selected] if any(option["id"] == selected for option in options) else []


def _playback_clock(session: dict, options: list[dict]) -> dict | None:
    active = _active_output_ids(session, options)
    selected = _selected_output(session, options)
    device_id = selected if selected in active else next(iter(active), "")
    report = session.get("devices", {}).get(device_id, {}).get("playback", {})
    if (report.get("entryId") != session.get("currentId") or
            report.get("outputRevision") != session.get("outputRevision", 0) or
            report.get("clockUpdatedAt") != session.get("updatedAt") or
            time.time() - report.get("reportedAt", 0) > 12 or
            not isinstance(report.get("position"), (int, float))):
        return None
    playing = bool(session.get("playing") and report.get("state") in {"playing", "muted"})
    return {"deviceId": device_id, "entryId": session.get("currentId"),
            "position": report["position"] + (report.get("transportDelay", 0) if playing else 0),
            "updatedAt": report["reportedAt"], "playing": playing}


def _visible(session: dict, claims: dict) -> dict:
    member = _member(session, claims)
    devices = _device_options(session)
    output = _selected_output(session, devices)
    return {
        "id": session["id"], "hostName": session["hostName"],
        "isHost": member["id"] == session["hostId"],
        "members": [{"id": _member_key(session, row["id"]), "name": row["name"], "isHost": row["id"] == session["hostId"]} for row in session["members"]],
        "joinLocked": bool(session.get("joinLocked")),
        "queue": [{k: v for k, v in row.items() if k != "sourceMemberId"} for row in session["queue"]], "currentId": session.get("currentId") or "",
        "playing": bool(session.get("playing")), "position": float(session.get("position") or 0),
        "shuffle": bool(session.get("shuffle")), "repeat": bool(session.get("repeat")),
        "autoplay": bool(session.get("autoplay")),
        "autoplayLoading": bool(session.get("autoplayGeneration")) and time.time() - session.get("autoplayStartedAt", 0) < 20,
        "autoplayEmpty": bool(session.get("autoplayEmpty")),
        "crossfade": bool(session.get("crossfade")),
        "transition": session.get("transition"),
        "updatedAt": session.get("updatedAt"), "serverNow": time.time(), "revision": session["revision"],
        "allowGuestControls": True,
        "outputDeviceId": output,
        "multiDevice": bool(session.get("playOnAllDevices", False)),
        "devices": devices,
        "activeOutputIds": _active_output_ids(session, devices),
        "playbackClock": _playback_clock(session, devices),
        "outputRevision": session.get("outputRevision", 0),
        "expiresAt": session["expiresAt"],
    }


def _member_key(session: dict, user_id: str) -> str:
    return hashlib.sha256((session["id"] + ":" + user_id).encode()).hexdigest()[:24]


async def resumable(claims: dict) -> dict | None:
    user_id = identity(claims)
    candidates = []
    for path in (get_settings().app_user_data_dir / "jams").glob("*.json"):
        try:
            session = _read(path.stem)
        except HTTPException:
            continue
        member = next((row for row in session["members"] if row["id"] == user_id), None)
        if member:
            candidates.append((float(member.get("lastSeen") or session.get("lastPresenceAt") or session.get("createdAt") or 0), session))
    if not candidates:
        return None
    return _visible(max(candidates, key=lambda pair: pair[0])[1], claims)


async def discover(claims: dict) -> list[dict]:
    user_id = identity(claims)
    rooms = []
    for path in (get_settings().app_user_data_dir / "jams").glob("*.json"):
        try:
            session = _read(path.stem)
        except HTTPException:
            continue
        if user_id in session.get("removedMembers", []) or not _connected_devices(session):
            continue
        rooms.append({"id": session["id"], "hostName": session["hostName"],
                      "memberCount": len(session["members"]), "joinLocked": bool(session.get("joinLocked")),
                      "joined": any(row["id"] == user_id for row in session["members"]),
                      "createdAt": session.get("createdAt", session["expiresAt"] - _LIFETIME)})
    return sorted(rooms, key=lambda row: (row["createdAt"], row["id"]))[:64]


async def admissions(session_id: str, claims: dict, locked: bool) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _host(session, claims)
        session["joinLocked"] = locked
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def remove_member(session_id: str, claims: dict, member_key: str) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _host(session, claims)
        member = next((row for row in session["members"] if _member_key(session, row["id"]) == member_key), None)
        if not member:
            raise HTTPException(404, "This person is no longer in the Jam")
        if member["id"] == session["hostId"]:
            raise HTTPException(400, "End the Jam to leave as host")
        user_id = member["id"]
        session.setdefault("removedMembers", []).append(user_id)
        _remove_participant(session, user_id)
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def create(claims: dict, *, autoplay: bool = False, crossfade: bool = False) -> tuple[dict, str]:
    user, password = await nav.viewer_credentials(claims)
    if not user or not password:
        raise HTTPException(409, "Link your personal Navidrome account before hosting a Jam")
    host_id = identity(claims)
    name = str(claims.get("name") or claims.get("sub") or user)[:60]
    invite = secrets.token_urlsafe(24)
    now = time.time()
    session = {
        "id": secrets.token_hex(12), "hostId": host_id, "hostName": name,
        "inviteHash": hashlib.sha256(invite.encode()).hexdigest(),
        "members": [{"id": host_id, "name": name}], "queue": [], "currentId": "",
        "devices": {}, "outputDeviceId": "", "playOnAllDevices": False,
        "playing": False, "position": 0, "shuffle": False, "repeat": False, "autoplay": autoplay, "crossfade": crossfade, "updatedAt": now, "revision": 1,
        "allowGuestControls": True, "joinLocked": False, "createdAt": now, "expiresAt": now + _LIFETIME,
    }
    async with _LOCK:
        _save(session)
    return _visible(session, claims), invite


async def join(session_id: str, claims: dict, invite: str) -> dict:
    async with _LOCK:
        session = _read(session_id)
        user_id = identity(claims)
        if user_id in session.get("removedMembers", []):
            raise HTTPException(403, "The host removed you from this Jam")
        digest = hashlib.sha256(invite.encode()).hexdigest()
        if invite and not hmac.compare_digest(digest, session["inviteHash"]):
            raise HTTPException(403, "Invalid Jam invitation")
        if not any(row["id"] == user_id for row in session["members"]):
            if session.get("joinLocked"):
                raise HTTPException(409, "The host has locked joining for this Jam")
            if len(session["members"]) >= _MAX_MEMBERS:
                raise HTTPException(409, "This Jam is full")
            session["members"].append({"id": user_id, "name": str(claims.get("name") or claims.get("sub") or "Guest")[:60]})
            session["revision"] += 1
            _save(session)
        return _visible(session, claims)


async def get(session_id: str, claims: dict) -> dict:
    return _visible(_read(session_id), claims)


async def claim_listener(session_id: str, claims: dict, device_id: str, label: str = "Device", activate: bool = True) -> dict:
    if not re.fullmatch(r"[a-f0-9]{32}", device_id):
        raise HTTPException(400, "Invalid Jam device")
    async with _LOCK:
        session = _read(session_id)
        member = _member(session, claims)
        member["lastSeen"] = time.time()
        devices = session.setdefault("devices", {})
        old = devices.get(device_id)
        if old and old["memberId"] != member["id"]:
            raise HTTPException(409, "This device belongs to another Jam member")
        device = {"memberId": member["id"], "name": member["name"],
                  "label": re.sub(r"[^\w .()·\-]", "", label)[:48] or "Device"}
        changed = device_id not in _connected_devices(session) or any(old.get(k) != v for k, v in device.items())
        if old and old.get("playback"):
            device["playback"] = old["playback"]
        device["lastSeen"] = time.time()
        devices[device_id] = device
        session["lastPresenceAt"] = time.time()
        if session.pop("pausedForDisconnect", False):
            session["playing"] = bool(session.get("currentId"))
            session["updatedAt"] = time.time()
            if not _active_output_ids(session, _device_options(session)):
                session["outputDeviceId"] = device_id
                _prefer_device(session, device_id)
                session["outputRevision"] = session.get("outputRevision", 0) + 1
            changed = True
        if activate:
            changed = changed or session.get("outputDeviceId") != device_id or session.get("playOnAllDevices", False)
            if session.get("outputDeviceId") != device_id or session.get("playOnAllDevices", False):
                session["outputRevision"] = session.get("outputRevision", 0) + 1
            session["outputDeviceId"] = device_id
            _prefer_device(session, device_id)
            session["playOnAllDevices"] = False
        if changed:
            session["revision"] += 1
        _save(session, publish=changed)
        return _visible(session, claims)


async def listener_state(session_id: str, claims: dict, device_id: str, report: dict) -> dict:
    """Acknowledge media on the destination, never change the shared clock."""
    if report.get("state") not in {"playing", "loading", "blocked", "error", "paused", "remote", "muted"}:
        raise HTTPException(400, "Invalid device playback state")
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        device = session.get("devices", {}).get(device_id)
        if not device or device["memberId"] != identity(claims):
            raise HTTPException(403, "Register this Jam device first")
        if report.get("entryId") != session.get("currentId") or report.get("outputRevision") != session.get("outputRevision", 0):
            return _visible(session, claims)
        if report.get("clockUpdatedAt") is not None and report["clockUpdatedAt"] != session.get("updatedAt"):
            return _visible(session, claims)
        previous = device.get("playback", {})
        playback = {key: report.get(key) for key in ("entryId", "outputRevision", "state", "clockUpdatedAt")}
        playback["clientVersion"] = str(report.get("clientVersion") or "")[:16]
        playback["audioReady"] = report.get("audioReady") is True
        native = report.get("nativeControls")
        playback["nativeControls"] = native if native in {"active", "idle", "disabled", "waiting", "failed", "unavailable"} else ""
        changed = any(previous.get(key) != value for key, value in playback.items())
        playback["reportedAt"] = time.time()
        position = report.get("position")
        if isinstance(position, (int, float)) and not isinstance(position, bool) and math.isfinite(position):
            playback["position"] = min(86400, max(0, float(position)))
        delay = report.get("transportDelay", 0)
        playback["transportDelay"] = min(1, max(0, float(delay))) if isinstance(delay, (int, float)) and math.isfinite(delay) else 0
        device["playback"] = playback
        device["lastSeen"] = time.time()
        session["lastPresenceAt"] = time.time()
        if changed:
            session["revision"] += 1
        _save(session, publish=changed)
        return _visible(session, claims)


async def select_output(session_id: str, claims: dict, device_id: str) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        if device_id not in _connected_devices(session):
            raise HTTPException(404, "This device is no longer connected to the Jam")
        session["outputRevision"] = session.get("outputRevision", 0) + 1
        session["outputDeviceId"] = device_id
        _prefer_device(session, device_id)
        session["playOnAllDevices"] = False
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def listener_mode(session_id: str, claims: dict, device_id: str, multi: bool) -> dict:
    if not re.fullmatch(r"[a-f0-9]{32}", device_id):
        raise HTTPException(400, "Invalid Jam device")
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        if not _connected_devices(session):
            raise HTTPException(409, "Connect a device before changing playback mode")
        row = session.get("devices", {}).get(device_id)
        if row and row["memberId"] == identity(claims):
            _prefer_device(session, device_id)
        if bool(session.get("playOnAllDevices")) != multi:
            session["outputRevision"] = session.get("outputRevision", 0) + 1
        session["playOnAllDevices"] = multi
        if not multi and not session.get("outputDeviceId"):
            session["outputDeviceId"] = next(iter(_connected_devices(session)))
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


def _remove_participant(session: dict, user_id: str) -> None:
    session["members"] = [row for row in session["members"] if row["id"] != user_id]
    removed = [device for device, row in session.get("devices", {}).items() if row["memberId"] == user_id]
    for device in removed:
        del session["devices"][device]
    if session.get("outputDeviceId") in removed:
        session["outputDeviceId"] = next(iter(session.get("devices", {})), "")


async def leave(session_id: str, claims: dict) -> None:
    async with _LOCK:
        session = _read(session_id)
        if session["hostId"] == identity(claims):
            session["closed"] = True
        else:
            _member(session, claims)
            _remove_participant(session, identity(claims))
        session["revision"] += 1
        _save(session)


async def settings(session_id: str, claims: dict, allow_guest_controls: bool) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _host(session, claims)
        # Older clients can still call this endpoint, but a participant's
        # ability to control the Jam no longer depends on a host toggle.
        return _visible(session, claims)


async def playback_option(session_id: str, claims: dict, option: str, enabled: bool) -> dict:
    if option not in {"shuffle", "repeat", "autoplay", "crossfade"}:
        raise HTTPException(400, "Unknown playback option")
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        if option == "shuffle" and enabled and not session.get("shuffle"):
            # The visible queue is the playback order. Only upcoming ready
            # songs are shuffled; the current song and clock stay untouched.
            current = next((i for i, row in enumerate(session["queue"]) if row["id"] == session["currentId"]), -1)
            following = session["queue"][current + 1:]
            ready = [row for row in following if row["status"] == "ready" and not row.get("autoplay")]
            secrets.SystemRandom().shuffle(ready)
            session["queue"][current + 1:] = ready + [row for row in following if row["status"] != "ready" or row.get("autoplay")]
        generation = None
        if option == "autoplay" and enabled and session.get("autoplay"):
            current = next((i for i, row in enumerate(session["queue"]) if row["id"] == session["currentId"]), -1)
            count = sum(bool(row.get("autoplay")) and row["status"] == "ready" for row in session["queue"][current + 1:])
            loading = session.get("autoplayGeneration") and time.time() - session.get("autoplayStartedAt", 0) < 20
            cooldown = session.get("autoplaySeed") == session.get("currentId") and time.time() - session.get("autoplayAttemptAt", 0) < 15
            if loading or count >= 3 or cooldown:
                return _visible(session, claims)
        if option == "autoplay":
            session.pop("autoplayGeneration", None)
            if enabled:
                generation = secrets.token_hex(8)
                session["autoplayGeneration"] = generation
                session["autoplayStartedAt"] = time.time()
                session["autoplayAttemptAt"] = time.time()
                session["autoplaySeed"] = session.get("currentId")
                session["autoplayEmpty"] = False
            else:
                session["queue"] = [row for row in session["queue"]
                                    if not row.get("autoplay") or row["id"] == session["currentId"]]
        session[option] = enabled
        session["revision"] += 1
        _save(session)
        if generation is None:
            return _visible(session, claims)

    try:
        picks = await _autoplay_picks(session)
    except Exception:
        picks = []
    async with _LOCK:
        updated = _read(session_id)
        _member(updated, claims)
        if updated.get("autoplayGeneration") == generation:
            updated.pop("autoplayGeneration", None)
            if updated["currentId"] == session["currentId"]:
                _append_autoplay(updated, picks)
                index = next((i for i, row in enumerate(updated["queue"]) if row["id"] == updated["currentId"]), -1)
                updated["autoplayEmpty"] = not any(row.get("autoplay") for row in updated["queue"][index + 1:])
            updated["revision"] += 1
            _save(updated)
        return _visible(updated, claims)


def _host_credentials(session: dict) -> tuple[str, str]:
    from app.auth.navidrome_store import get_credentials
    credentials = get_credentials(session["hostId"])
    if not credentials:
        raise HTTPException(409, "The host's music account is unavailable")
    return credentials


def _track(row: dict, added_by: str) -> dict:
    return {
        "id": secrets.token_hex(8), "trackId": str(row.get("id") or ""),
        "title": str(row.get("title") or "")[:200],
        "artist": str(row.get("artist") or "")[:160],
        "album": str(row.get("album") or "")[:160],
        "coverArt": str(row.get("coverArt") or row.get("albumId") or "")[:128],
        "artwork": str(row.get("artwork") or "")[:400],
        "duration": int(row.get("duration") or 0), "addedBy": added_by,
        "status": "ready" if row.get("id") else "pending",
    }


async def _autoplay_picks(session: dict) -> list[dict]:
    from app.services.music import autoplay
    from app.services.music.recommendations import song_key
    current = next((row for row in session["queue"] if row["id"] == session["currentId"]), None)
    if not current:
        return []
    user, password = _host_credentials(session)
    ids = {row.get("trackId") for row in session["queue"] if row.get("trackId")}
    identities = {song_key(row.get("artist", ""), row.get("title", "")) for row in session["queue"]}
    def distinct(rows):
        return [row for row in rows if row.get("id") and row["id"] not in ids and
                song_key(row.get("artist", ""), row.get("title", "")) not in identities]
    # Use solo's song-radio pipeline, including genre and library fallbacks.
    # A nonempty response containing only queued songs is still an empty result.
    try:
        result = await asyncio.wait_for(autoplay.similar_songs(current.get("trackId", ""), limit=20, exclude=ids,
            title=current.get("title", ""), artist=current.get("artist", ""), album=current.get("album", ""),
            user=user, password=password), timeout=10)
        picks = distinct(result.get("items") or [])
        if picks:
            return picks
    except Exception:
        pass
    for fetch in (lambda: nav.random_songs(120, user=user, password=password),
                  lambda: nav.search_tracks(current.get("artist", ""), song_count=100, user=user, password=password)):
        try:
            picks = distinct(await asyncio.wait_for(fetch(), timeout=3))
            if picks:
                return picks
        except Exception:
            pass
    return []


def _append_autoplay(session: dict, picks: list[dict]) -> None:
    from app.services.music.recommendations import song_key
    queue = session["queue"]
    current = next((i for i, row in enumerate(queue) if row["id"] == session["currentId"]), -1)
    room = min(_MAX_QUEUE - len(queue), 8 - sum(bool(row.get("autoplay")) for row in queue[current + 1:]))
    seen = {song_key(row["artist"], row["title"]) for row in queue}
    for song in picks:
        identity = song_key(song.get("artist") or "", song.get("title") or "")
        if room <= 0:
            break
        if song.get("id") and identity not in seen:
            queue.append({**_track(song, "Autoplay"), "autoplay": True})
            seen.add(identity)
            room -= 1


def _manual_queue_end(session: dict) -> int:
    queue = session["queue"]
    current = next((i for i, row in enumerate(queue) if row["id"] == session["currentId"]), -1)
    return next((i for i in range(current + 1, len(queue)) if queue[i].get("autoplay")), len(queue))


async def add(session_id: str, claims: dict, track_id: str = "", artist: str = "", title: str = "", artwork: str = "", shared_playlist_id: str = "", own_library: bool = False) -> dict:
    artist, title = artist.strip()[:160], title.strip()[:200]
    from urllib.parse import urlsplit
    parsed = urlsplit(artwork.strip()[:400])
    artwork = artwork.strip()[:400] if parsed.scheme == "https" and parsed.hostname in {
        "cdn-images.dzcdn.net", "is1-ssl.mzstatic.com", "is2-ssl.mzstatic.com",
        "is3-ssl.mzstatic.com", "is4-ssl.mzstatic.com", "is5-ssl.mzstatic.com",
    } else ""
    async with _LOCK:
        session = _read(session_id)
        member = _member(session, claims)
        if len(session["queue"]) >= _MAX_QUEUE:
            raise HTTPException(409, "Jam queue is full")
        song = None
        source_owner = ""
        source_member = ""
        if shared_playlist_id:
            if not track_id:
                raise HTTPException(400, "Choose a song from the public playlist")
            from app.routers.services import _public_playlist_access
            viewer, viewer_password = await nav.viewer_credentials(claims)
            visible = await nav.playlist_detail(shared_playlist_id, user=viewer, password=viewer_password)
            shared = await _public_playlist_access(visible, viewer, viewer_password)
            if not shared:
                raise HTTPException(404, "Public playlist unavailable")
            song = next((row for row in shared[0].get("tracks", []) if str(row.get("id")) == track_id), None)
            if not song:
                raise HTTPException(404, "Song unavailable in this public playlist")
            source_owner = str(shared[0]["owner"])
        elif track_id:
            if own_library:
                user, password = await nav.viewer_credentials(claims)
                if not user or not password:
                    raise HTTPException(409, "Link your music account before sharing a song")
                source_member = member["id"]
            else:
                user, password = _host_credentials(session)
            response = await nav._get("/rest/getSong.view", {"id": track_id}, user=user, password=password)
            song = response.get("song") if response.get("status") == "ok" else None
            if not song or str(song.get("id")) != track_id:
                raise HTTPException(404, "This song is unavailable in the selected library")
        elif artist and title:
            user, password = _host_credentials(session)
            matches = await nav.search_tracks(f"{artist} {title}", song_count=12, user=user, password=password)
            from app.services.music.recommendations import identity_match_text
            song = next((row for row in matches if identity_match_text(row.get("artist")) == identity_match_text(artist)
                         and identity_match_text(row.get("title"), title=True) == identity_match_text(title, title=True)), None)
        else:
            raise HTTPException(400, "Choose a song or provide an artist and title")
        if any(row.get("trackId") and row["trackId"] == (song or {}).get("id") for row in session["queue"]):
            raise HTTPException(409, "Song is already in this Jam")
        from app.services.music.recommendations import song_key
        if any(song_key(row["artist"], row["title"]) == song_key((song or {}).get("artist") or artist,
                                                                  (song or {}).get("title") or title)
               for row in session["queue"]):
            raise HTTPException(409, "Song is already in this Jam")
        entry = _track({**song, "artwork": artwork} if song else
                       {"artist": artist, "title": title, "artwork": artwork}, member["name"])
        if source_member:
            entry["sourceMemberId"] = source_member
        if source_owner:
            entry["sourceOwner"] = source_owner
            entry["sharedPlaylistId"] = shared_playlist_id
        session["queue"].insert(_manual_queue_end(session), entry)
        if not session["currentId"] and entry["status"] == "ready":
            session["currentId"] = entry["id"]
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def resolve_pending(session_id: str, claims: dict) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        if not any(row["status"] == "pending" for row in session["queue"]):
            return _visible(session, claims)
        user, password = _host_credentials(session)
        from app.services.music.recommendations import identity_match_text
        changed = False
        for entry in session["queue"]:
            if entry["status"] != "pending":
                continue
            matches = await nav.search_tracks(f"{entry['artist']} {entry['title']}", song_count=12, user=user, password=password)
            song = next((row for row in matches if identity_match_text(row.get("artist")) == identity_match_text(entry["artist"])
                         and identity_match_text(row.get("title"), title=True) == identity_match_text(entry["title"], title=True)), None)
            if song:
                entry.update({key: value for key, value in _track(song, entry["addedBy"]).items() if key not in {"id", "addedBy"}})
                changed = True
        if changed:
            if not session["currentId"]:
                session["currentId"] = next((row["id"] for row in session["queue"] if row["status"] == "ready"), "")
            session["revision"] += 1
            _save(session)
        return _visible(session, claims)


async def edit_queue(session_id: str, claims: dict, action: str, entry_id: str, index: int = 0) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        queue = session["queue"]
        entry = next((row for row in queue if row["id"] == entry_id), None)
        if not entry:
            raise HTTPException(404, "Song not in Jam")
        if action == "remove":
            queue.remove(entry)
            if session["currentId"] == entry_id:
                session.update(currentId=next((row["id"] for row in queue if row["status"] == "ready"), ""), position=0, playing=False)
                session["updatedAt"] = time.time()
        elif action == "keep" and entry.get("autoplay"):
            entry.pop("autoplay", None)
            if entry_id != session["currentId"]:
                queue.remove(entry)
                queue.insert(_manual_queue_end(session), entry)
        elif action == "move":
            queue.remove(entry)
            queue.insert(max(0, min(index, len(queue))), entry)
        else:
            raise HTTPException(400, "Unknown queue action")
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def playback(session_id: str, claims: dict, entry_id: str, playing: bool, position: float,
                   expected_revision: int | None = None) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _member(session, claims)
        if expected_revision is not None and session["revision"] != expected_revision:
            return _visible(session, claims)
        if not isinstance(position, (int, float)) or not 0 <= position <= 24 * 3600:
            raise HTTPException(400, "Invalid playback position")
        entry = next((row for row in session["queue"] if row["id"] == entry_id and row["status"] == "ready"), None)
        if not entry:
            raise HTTPException(404, "Playable song not in Jam")
        old = (session["currentId"], session["playing"], int(session["position"] // 3))
        session.pop("transition", None)
        session.update(currentId=entry_id, playing=playing, position=position, updatedAt=time.time())
        if old != (entry_id, playing, int(position // 3)):
            session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def advance_finished(session_id: str, claims: dict, entry_id: str, device_id: str,
                           fade_to: str = "") -> dict:
    """Advance once when the active listener reaches the end of a shared song."""
    if not re.fullmatch(r"[a-f0-9]{32}", device_id):
        raise HTTPException(400, "Invalid Jam device")
    snapshot = _read(session_id)
    _member(snapshot, claims)
    index = next((i for i, row in enumerate(snapshot["queue"]) if row["id"] == snapshot.get("currentId")), -1)
    if not fade_to and snapshot.get("autoplay") and not any(row["status"] == "ready" for row in snapshot["queue"][index + 1:]):
        await playback_option(session_id, claims, "autoplay", True)
    async with _LOCK:
        session = _read(session_id)
        member = _member(session, claims)
        if session["currentId"] != entry_id or not session["playing"]:
            return _visible(session, claims)  # another listener has already advanced
        if session.get("devices", {}).get(device_id, {}).get("memberId") != identity(claims) or device_id not in _active_output_ids(session, _device_options(session)):
            raise HTTPException(403, "Listen on this device before advancing the Jam")
        rows = [row for row in session["queue"] if row["status"] == "ready"]
        index = next((i for i, row in enumerate(rows) if row["id"] == entry_id), -1)
        if index < 0:
            raise HTTPException(409, "This song is no longer playing")
        current = rows[index]
        elapsed = float(session.get("position") or 0) + max(0, time.time() - float(session.get("updatedAt") or 0))
        duration = int(current.get("duration") or 0)
        audible = _playback_clock(session, _device_options(session))
        if audible:
            elapsed = audible["position"] + (max(0, time.time() - audible["updatedAt"]) if audible["playing"] else 0)
        if fade_to:
            following = rows[index + 1] if index + 1 < len(rows) else None
            if (not session.get("crossfade") or session.get("repeat") or not following
                    or following["id"] != fade_to or duration < 23):
                return _visible(session, claims)
            remaining = duration - elapsed
            if not 1 < remaining <= 6.25:
                return _visible(session, claims)
            session.update(currentId=fade_to, position=0, updatedAt=time.time(),
                           transition={"fromId": entry_id, "seconds": remaining})
            session["revision"] += 1
            _save(session)
            return _visible(session, claims)
        session.pop("transition", None)
        if duration and elapsed < max(0, duration - 6):
            raise HTTPException(409, "The shared song has not finished")
        if session.get("repeat"):
            session["playing"] = True
        elif rows[index + 1:]:
            session.update(currentId=rows[index + 1]["id"], playing=True)
        else:
            next_row = next((row for row in session["queue"][session["queue"].index(current) + 1:]
                             if row["status"] == "ready"), None)
            if next_row:
                session.update(currentId=next_row["id"], playing=True)
            else:
                session["playing"] = False
        session.update(position=0, updatedAt=time.time())
        session["revision"] += 1
        _save(session)
        return _visible(session, claims)


async def stream_access(session_id: str, claims: dict, entry_id: str) -> tuple[str, str, str]:
    session = _read(session_id)
    _member(session, claims)
    entry = next((row for row in session["queue"] if row["id"] == entry_id and row["status"] == "ready"), None)
    if not entry:
        raise HTTPException(404, "Song not available in this Jam")
    if entry.get("sourceMemberId"):
        source_member = entry["sourceMemberId"]
        if not any(member["id"] == source_member for member in session["members"]):
            raise HTTPException(404, "The person sharing this song has left the Jam")
        from app.auth.navidrome_store import get_credentials
        credentials = get_credentials(source_member)
        if not credentials:
            raise HTTPException(409, "The shared music account is unavailable")
        return entry["trackId"], *credentials
    if entry.get("sharedPlaylistId"):
        from app.auth.navidrome_store import credentials_for_user
        owner = str(entry.get("sourceOwner") or "")
        credentials = await asyncio.to_thread(credentials_for_user, owner)
        if not credentials or credentials[0].casefold() != owner.casefold():
            raise HTTPException(404, "Public playlist owner unavailable")
        visible = await nav.playlist_detail(entry["sharedPlaylistId"], user=credentials[0], password=credentials[1])
        if not visible or not visible.get("public") or str(visible.get("owner") or "").casefold() != owner.casefold() or not any(
            str(row.get("id")) == entry["trackId"] for row in visible.get("tracks", [])
        ):
            raise HTTPException(404, "Song is no longer shared")
        return entry["trackId"], credentials[0], credentials[1]
    user, password = _host_credentials(session)
    return entry["trackId"], user, password


async def mark_requested(session_id: str, claims: dict, entry_id: str, requested: bool) -> dict:
    async with _LOCK:
        session = _read(session_id)
        _host(session, claims)
        entry = next((row for row in session["queue"] if row["id"] == entry_id and row["status"] == "pending"), None)
        if not entry:
            raise HTTPException(409, "This song is no longer pending")
        if requested and time.time() - float(entry.get("requestedAt") or 0) < 600:
            raise HTTPException(409, "This song has already been requested")
        entry["requestedAt"] = time.time() if requested else 0
        session["revision"] += 1
        _save(session)
        return entry.copy()
