"""Small, in-memory watch rooms. Media still uses each viewer's own player/auth.

Like the video stream sessions, rooms live in the single application process and
end on restart. No tick task or disk writes: the clock advances mathematically;
long polls wake only on a command, membership change, or a presence heartbeat.
"""
from __future__ import annotations

import asyncio
import math
import logging
import re
import secrets
import time
from dataclasses import dataclass, field

from fastapi import HTTPException

from app.services.media import jellyfin

TTL = 1800
MAX_ROOMS = 64
MAX_MEMBERS = 32
PREPARE_LIMIT = 30
RAPID_REBUFFER_WINDOW = 10
MAX_RAPID_REBUFFERS = 3
logger = logging.getLogger(__name__)


@dataclass
class Room:
    id: str
    host: str
    media: dict
    members: dict
    position: float = 0
    playing: bool = False
    rate: float = 1
    revision: int = 1
    transport_revision: int = 1
    generation: int = 1
    buffering: bool = False
    buffer_target: int = 6
    prepare_started: float = 0
    prepare_failure: str = ""
    rapid_rebuffers: int = 0
    rapid_resyncs: int = 0
    resyncing: bool = False
    changed: float = field(default_factory=time.monotonic)
    touched: float = field(default_factory=time.monotonic)
    event: asyncio.Event = field(default_factory=asyncio.Event)


_rooms: dict[str, Room] = {}


def identity(claims: dict) -> str:
    key = str(claims.get("jellyfin_id") or claims.get("sub") or "")
    if not key:
        raise HTTPException(401, "Sign in to watch together")
    return key


def _member(claims: dict) -> dict:
    return {"id": secrets.token_hex(8), "name": str(claims.get("name") or claims.get("sub") or "Viewer")[:80],
            "seen": time.monotonic(), "reported": 0, "ready": False, "generation": 0, "rtt": 0, "buffer_ahead": 0, "buffer_limit": 60}


def _prune() -> None:
    for sid, room in list(_rooms.items()):
        if time.monotonic() - room.touched > TTL:
            del _rooms[sid]
            room.event.set()


def _room(sid: str, claims: dict, *, member: bool = True) -> Room:
    _prune()
    room = _rooms.get(sid)
    if room is None:
        raise HTTPException(410, "This Watch Together session has ended")
    if member and identity(claims) not in room.members:
        raise HTTPException(403, "Join this session first")
    return room


def shares_library_title(sid: str, claims: dict, item_id: str) -> bool:
    _prune()
    room = _rooms.get(sid)
    return bool(room and identity(claims) in room.members
                and room.media["kind"] == "library" and room.media["id"] == item_id)


def _changed(room: Room) -> None:
    room.revision += 1
    room.touched = time.monotonic()
    room.event.set()
    room.event = asyncio.Event()


def _position(room: Room) -> float:
    return room.position + (max(0, time.monotonic() - room.changed) * room.rate
                            if room.playing and not room.buffering else 0)


def _hold(room: Room, *, rebuffer: bool = False, continuing: bool = False, resync: bool = False) -> None:
    """Freeze the destination once; never make a stalled viewer chase it."""
    if rebuffer:
        room.buffer_target = min(20, room.buffer_target + 6)
    room.position = _position(room)
    room.changed = time.monotonic()
    if not continuing:
        room.prepare_started = room.changed
    room.resyncing = resync and (not continuing or room.resyncing)
    room.prepare_failure = ""
    room.buffering = True
    room.generation += 1
    for member in room.members.values():
        member["ready"] = False
    logger.info("watch-together preparing members=%s target_seconds=%s rebuffer=%s resync=%s",
                len(room.members), _buffer_target(room), rebuffer, room.resyncing)


def _buffer_target(room: Room) -> int:
    # Reserve can keep growing during playback. Don't make it a startup gate
    # once preparation has already consumed half the user's wait budget.
    now = time.monotonic()
    preparing = room.buffering or (room.playing and now < room.changed)
    return 2 if preparing and (room.resyncing or now - room.prepare_started >= 15) else room.buffer_target


def _stop_preparation(room: Room, reason: str) -> None:
    logger.info(
        "watch-together preparation-stopped reason=%s members=%s ready=%s buffer_min_seconds=%.1f",
        reason, len(room.members), sum(m["ready"] for m in room.members.values()),
        min(m["buffer_ahead"] for m in room.members.values()),
    )
    room.playing = room.buffering = False
    room.prepare_failure = reason
    room.changed = time.monotonic()
    room.generation += 1
    room.transport_revision += 1
    _changed(room)


def _interrupt(room: Room, now: float, *, buffer_ahead: float | None = None,
               reason: str | None = None, clock_error_ms: int | None = None) -> None:
    """Realign buffered video without treating it as bandwidth starvation."""
    scheduled = now < room.changed
    resync = reason == "drift"
    if not scheduled:
        if now - room.changed >= RAPID_REBUFFER_WINDOW:
            room.rapid_rebuffers = room.rapid_resyncs = 0
        if resync:
            room.rapid_resyncs += 1
        else:
            room.rapid_rebuffers += 1
        logger.info("watch-together interrupted buffer_seconds=%s rapid_rebuffers=%s rapid_resyncs=%s reason=%s clock_error_ms=%s",
                    round(buffer_ahead, 1) if buffer_ahead is not None else "offline", room.rapid_rebuffers,
                    room.rapid_resyncs, reason or ("unreported" if buffer_ahead is not None else "offline"),
                    clock_error_ms)
    # Clients predating the reason field keep the original reserve behavior.
    starvation = reason == "low-buffer" or (reason is None and buffer_ahead is not None)
    _hold(room, rebuffer=not scheduled and starvation, continuing=scheduled, resync=resync)
    if room.rapid_resyncs >= MAX_RAPID_REBUFFERS:
        _stop_preparation(room, "repeated-drift")
    elif room.rapid_rebuffers >= MAX_RAPID_REBUFFERS:
        _stop_preparation(room, "repeated-buffering")
    else:
        _changed(room)


def _check_health(room: Room) -> None:
    if room.playing and room.buffering and time.monotonic() - room.prepare_started >= PREPARE_LIMIT:
        _stop_preparation(room, "timeout")
        return
    # Losing the control connection also pauses the group. An absent member
    # remains visible; only leaving/removing them stops waiting for them.
    if room.playing and not room.buffering and any(
        time.monotonic() - m["reported"] > 12 for m in room.members.values()
    ):
        _interrupt(room, time.monotonic())


def _release(room: Room) -> None:
    now = time.monotonic()
    if room.playing and room.buffering and all(
        m["ready"] and m["generation"] == room.generation and now - m["reported"] < 10
        for m in room.members.values()
    ):
        # All clients schedule against this same server clock, after allowing
        # time for the notification to reach the slowest recent connection.
        lead = min(5, max(1.2, max(m["rtt"] for m in room.members.values()) * 1.5 + .75))
        # Leave enough time for the shared start to arrive before the deadline.
        # If it cannot, keep holding until the explicit timeout; never start late.
        if now + lead > room.prepare_started + PREPARE_LIMIT:
            return
        logger.info("watch-together ready members=%s preparation_seconds=%.1f buffer_min_seconds=%.1f", len(room.members), now - room.prepare_started, min(m['buffer_ahead'] for m in room.members.values()))
        room.changed = now + lead
        room.buffering = False
        _changed(room)


def _state(room: Room, claims: dict) -> dict:
    now = time.monotonic()
    return {"id": room.id, "media": dict(room.media), "revision": room.revision,
            "transportRevision": room.transport_revision, "syncGeneration": room.generation,
            "serverTime": now, "clockAt": room.changed, "clockPosition": room.position,
            "position": _position(room), "playing": room.playing and not room.buffering, "rate": room.rate,
            "intentPlaying": room.playing, "bufferTarget": _buffer_target(room),
            "prepareStarted": room.prepare_started, "prepareLimit": PREPARE_LIMIT, "prepareTimedOut": bool(room.prepare_failure),
            "prepareFailure": room.prepare_failure,
            "phase": "paused" if not room.playing else "buffering" if room.buffering else "scheduled" if now < room.changed else "playing",
            "isHost": identity(claims) == room.host,
            "members": [{"id": m["id"], "name": m["name"], "isHost": uid == room.host,
                         "ready": m["ready"], "bufferAhead": round(m["buffer_ahead"], 1), "bufferTarget": min(_buffer_target(room), m["buffer_limit"]), "connected": now - m["reported"] < 12}
                        for uid, m in room.members.items()]}


async def validate_media(media: dict, claims: dict) -> dict:
    kind, mid = media.get("kind"), media.get("id")
    if kind == "youtube" and isinstance(mid, str) and re.fullmatch(r"[A-Za-z0-9_-]{11}", mid):
        # The existing YouTube playback endpoint checks actual availability for
        # every viewer. Do not accept stream URLs or a host's playback token.
        return {"kind": kind, "id": mid, "title": str(media.get("title") or "YouTube")[:200]}
    if kind != "library" or not isinstance(mid, str) or not re.fullmatch(r"[a-fA-F0-9]{32}", mid):
        raise HTTPException(400, "Choose a YouTube video, movie or TV episode")
    uid = claims.get("jellyfin_id")
    if not uid:
        raise HTTPException(403, "This account is not linked to Jellyfin")
    row = await jellyfin._get(f"/Users/{uid}/Items/{mid}")
    if not isinstance(row, dict) or row.get("Id") != mid or row.get("Type") not in {"Movie", "Episode", "Video"}:
        raise HTTPException(403, "This title is not available in your library")
    return {"kind": kind, "id": mid, "title": str(row.get("Name") or "Watch Together")[:200]}


def discover(claims: dict) -> list[dict]:
    identity(claims)
    _prune()
    # Browse rooms like Jam, but reveal a library title only after access has
    # been checked on join. No stream URLs, member IDs or credentials here.
    return [{"id": r.id, "hostName": r.members[r.host]["name"], "kind": r.media["kind"],
             "members": len(r.members), "joined": identity(claims) in r.members}
            for r in _rooms.values()]


async def create(claims: dict, media: dict) -> dict:
    media = await validate_media(media, claims)
    _prune()
    uid = identity(claims)
    if any(r.host == uid for r in _rooms.values()):
        raise HTTPException(409, "You already have a Watch Together session. Join it or end it first.")
    if len(_rooms) >= MAX_ROOMS:
        raise HTTPException(429, "All watch rooms are busy. Try again later.")
    room = Room(secrets.token_hex(12), uid, media, {uid: _member(claims)})
    _rooms[room.id] = room
    return _state(room, claims)


async def join(sid: str, claims: dict) -> dict:
    room = _room(sid, claims, member=False)
    media = dict(room.media)
    await validate_media(media, claims)
    room = _room(sid, claims, member=False)
    if media != room.media:
        raise HTTPException(409, "The video changed. Tap Join again.")
    uid = identity(claims)
    if uid not in room.members and len(room.members) >= MAX_MEMBERS:
        raise HTTPException(409, "This session is full")
    room.members.setdefault(uid, _member(claims))["seen"] = time.monotonic()
    if room.playing:
        _hold(room)
    _changed(room)
    return _state(room, claims)


async def state(sid: str, claims: dict, after: int = -1) -> dict:
    room = _room(sid, claims)
    room.members[identity(claims)]["seen"] = room.touched = time.monotonic()
    _check_health(room)
    if room.revision == after:
        try:
            await asyncio.wait_for(room.event.wait(), 3)
        except asyncio.TimeoutError:
            pass
    room = _room(sid, claims)
    _check_health(room)
    return _state(room, claims)


def playback(sid: str, claims: dict, *, revision: int, position: float, playing: bool, rate: float,
             transport_revision: int | None = None) -> dict:
    room = _room(sid, claims)
    if (transport_revision is not None and transport_revision != room.transport_revision) or (transport_revision is None and revision != room.revision):
        raise HTTPException(409, "Playback changed on another device; synchronising")
    if not math.isfinite(position) or not 0 <= position <= 604800 or rate not in {0.5, 0.75, 1, 1.25, 1.5, 2}:
        raise HTTPException(400, "Invalid playback position or speed")
    resync = room.prepare_failure == "repeated-drift"
    room.position, room.playing, room.rate = position, playing, rate
    room.prepare_failure = ""
    room.rapid_rebuffers = room.rapid_resyncs = 0
    room.changed = time.monotonic()
    room.transport_revision += 1
    room.buffering = False
    # A user seek/play is a new buffering barrier, even if the old stream was
    # ready. Readiness reports from before the command cannot release it.
    if playing:
        _hold(room, resync=resync)
    else:
        room.generation += 1
    room.members[identity(claims)]["seen"] = room.changed
    _changed(room)
    return _state(room, claims)


def report(sid: str, claims: dict, *, generation: int, ready: bool, position: float,
           buffer_ahead: float, duration: float, rtt: float, buffer_limit: float = 60,
           reason: str | None = None, clock_error_ms: int | None = None) -> dict:
    room = _room(sid, claims)
    _check_health(room)
    member = room.members[identity(claims)]
    now = time.monotonic()
    if generation != room.generation:
        return _state(room, claims)
    member["reported"] = member["seen"] = room.touched = now
    member["buffer_ahead"] = buffer_ahead
    member["buffer_limit"] = min(60, max(1, buffer_limit))
    member["rtt"] = min(10, max(0, rtt / 1000))
    target_buffer = min(_buffer_target(room), member["buffer_limit"])
    ahead_needed = min(target_buffer, max(0, duration - position - .1)) if duration else target_buffer
    # While preparing, require a usable buffer at the frozen room position.
    is_ready = ready and (not room.buffering or
                         (abs(position - room.position) < .75 and buffer_ahead >= ahead_needed))
    previous = member["ready"]
    member["ready"], member["generation"] = is_ready, generation
    if room.playing and not room.buffering and not is_ready:
        _interrupt(room, now, buffer_ahead=buffer_ahead, reason=reason, clock_error_ms=clock_error_ms)
    elif previous != is_ready:
        _changed(room)
    _release(room)
    return _state(room, claims)


async def select(sid: str, claims: dict, media: dict, revision: int, transport_revision: int | None = None) -> dict:
    _room(sid, claims)
    media = await validate_media(media, claims)
    room = _room(sid, claims)
    if (transport_revision is not None and transport_revision != room.transport_revision) or (transport_revision is None and room.revision != revision):
        raise HTTPException(409, "The session changed; try selecting the video again")
    room.media, room.position, room.playing, room.rate = media, 0, True, 1
    room.buffer_target = 6
    room.rapid_rebuffers = room.rapid_resyncs = 0
    room.changed = time.monotonic()
    room.transport_revision += 1
    _hold(room)
    _changed(room)
    return _state(room, claims)


def leave(sid: str, claims: dict) -> None:
    room = _room(sid, claims)
    uid = identity(claims)
    if uid == room.host:
        del _rooms[sid]
    else:
        del room.members[uid]
        _release(room)
    _changed(room)


def remove(sid: str, claims: dict, member_id: str) -> dict:
    room = _room(sid, claims)
    if identity(claims) != room.host:
        raise HTTPException(403, "Only the host can remove a disconnected viewer")
    uid = next((uid for uid, m in room.members.items() if m["id"] == member_id and uid != room.host), None)
    if uid is None:
        raise HTTPException(404, "Viewer not found")
    del room.members[uid]
    _release(room)
    _changed(room)
    return _state(room, claims)
