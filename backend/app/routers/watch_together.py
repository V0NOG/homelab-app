from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from app.auth.deps import require_auth
from app.services import watch_together as rooms

router = APIRouter()


class Media(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str = Field(max_length=16)
    id: str = Field(max_length=64)
    title: str = Field(default="", max_length=200)


class Selection(BaseModel):
    media: Media
    revision: StrictInt


class Playback(BaseModel):
    revision: StrictInt
    position: float = Field(ge=0, le=604800, allow_inf_nan=False)
    playing: StrictBool
    rate: float = 1


@router.get("")
async def discover(req: Request):
    return {"items": rooms.discover(require_auth(req))}


@router.post("")
async def create(req: Request, media: Media):
    return {"session": await rooms.create(require_auth(req), media.model_dump())}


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
    return {"session": await rooms.select(sid, require_auth(req), body.media.model_dump(), body.revision)}


@router.delete("/{sid}")
async def leave(req: Request, sid: str):
    rooms.leave(sid, require_auth(req))
    return {"ok": True}
