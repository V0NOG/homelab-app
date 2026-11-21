from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from app.auth.deps import require_auth
from app.routers.watch import adopt_room_stream
from app.services import watch_together as rooms

router = APIRouter()


class Media(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str = Field(max_length=16)
    id: str = Field(max_length=64)
    title: str = Field(default="", max_length=200)


class RoomCreate(Media):
    stream_token: str | None = Field(default=None, max_length=64)


class Selection(BaseModel):
    media: Media
    revision: StrictInt
    transport_revision: StrictInt | None = None


class Playback(BaseModel):
    revision: StrictInt
    position: float = Field(ge=0, le=604800, allow_inf_nan=False)
    playing: StrictBool
    rate: float = 1
    transport_revision: StrictInt | None = None


class Readiness(BaseModel):
    buffer_limit: float = Field(default=60, ge=1, le=60, allow_inf_nan=False)
    generation: StrictInt
    ready: StrictBool
    reason: Literal["source", "autoplay", "clock", "low-buffer", "decoder", "drift"] | None = None
    clock_error_ms: StrictInt | None = Field(default=None, ge=-60000, le=60000)
    position: float = Field(ge=0, le=604800, allow_inf_nan=False)
    buffer_ahead: float = Field(ge=0, le=604800, allow_inf_nan=False)
    duration: float = Field(ge=0, le=604800, allow_inf_nan=False)
    rtt: float = Field(ge=0, le=30000, allow_inf_nan=False)


@router.get("/clock")
async def clock(req: Request):
    require_auth(req)
    return {"serverTime": rooms.time.monotonic()}


@router.post("/{sid}/readiness")
async def readiness(req: Request, sid: str, body: Readiness):
    return {"session": rooms.report(sid, require_auth(req), **body.model_dump())}


@router.delete("/{sid}/members/{member_id}")
async def remove(req: Request, sid: str, member_id: str):
    return {"session": rooms.remove(sid, require_auth(req), member_id)}


@router.get("")
async def discover(req: Request):
    return {"items": rooms.discover(require_auth(req))}


@router.post("")
async def create(req: Request, body: RoomCreate):
    claims = require_auth(req)
    session = await rooms.create(claims, body.model_dump(exclude={"stream_token"}))
    if body.stream_token and body.kind == "library":
        adopt_room_stream(body.stream_token, claims, session["id"], body.id)
    return {"session": session}


@router.post("/{sid}/join")
async def join(req: Request, sid: str):
    return {"session": await rooms.join(sid, require_auth(req))}


@router.get("/{sid}")
async def state(req: Request, sid: str, after: int = -1):
    return {"session": await rooms.state(sid, require_auth(req), after)}


@router.post("/{sid}/playback")
async def playback(req: Request, sid: str, body: Playback):
    return {"session": rooms.playback(sid, require_auth(req), **body.model_dump())}


@router.post("/{sid}/media")
async def select(req: Request, sid: str, body: Selection):
    return {"session": await rooms.select(sid, require_auth(req), body.media.model_dump(), body.revision, body.transport_revision)}


@router.delete("/{sid}")
async def leave(req: Request, sid: str):
    rooms.leave(sid, require_auth(req))
    return {"ok": True}
