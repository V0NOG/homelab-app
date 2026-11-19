"""Loopback-only browser fixture using the real Watch Together routes/service.

Run with a Python environment containing backend test dependencies. No media
provider, real account or application background worker is started.
"""
import socket
import asyncio
import os
import re
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse, FileResponse

from app.routers import watch_together as router
from app.services import watch_together as rooms

app = FastAPI()
networks = {}


def claims(req: Request):
    user = req.headers.get("authorization", "").removeprefix("Bearer ")
    if user not in {"host", "guest", "other"}:
        raise HTTPException(401, "Fixture account required")
    return {"sub": user, "jellyfin_id": user, "name": user.title()}


async def item(path):
    return {"Id": path.rsplit("/", 1)[-1], "Type": "Movie", "Name": "Fixture video"}


router.require_auth = claims
rooms.jellyfin._get = item
app.include_router(router.router, prefix="/rooms")


@app.post("/reset")
def reset():
    rooms._rooms.clear()
    networks.clear()
    return {"ok": True}


@app.post("/network/{user}")
async def network(user: str, req: Request):
    networks[user] = await req.json()
    return {"ok": True}


@app.get("/media.mp4")
async def media(req: Request, user: str):
    return await stream_file(Path(os.environ["ATRIUM_TEST_MEDIA"]), req, user)


@app.get("/hls/{user}/{name}")
async def hls(req: Request, user: str, name: str):
    if not re.fullmatch(r"index\.m3u8|segment\d+\.ts", name):
        raise HTTPException(404)
    path = Path(os.environ["ATRIUM_TEST_HLS"]) / name
    if name.endswith(".m3u8"):
        return FileResponse(path, media_type="application/vnd.apple.mpegurl")
    return await stream_file(path, req, user)


async def stream_file(path: Path, req: Request, user: str):
    size = path.stat().st_size
    match = re.fullmatch(r"bytes=(\d+)-(\d*)", req.headers.get("range", ""))
    start, end = (int(match[1]), int(match[2]) if match[2] else size - 1) if match else (0, size - 1)
    end = min(end, size - 1)

    async def chunks():
        remaining = end - start + 1
        with path.open("rb") as source:
            source.seek(start)
            while remaining > 0:
                settings = networks.get(user, {})
                if settings.get("stalled"):
                    await asyncio.sleep(.1)
                    continue
                data = source.read(min(8192, remaining))
                if not data:
                    break
                yield data
                remaining -= len(data)
                await asyncio.sleep(len(data) / settings.get("bytesPerSecond", 500000))
    headers = {"Accept-Ranges": "bytes", "Content-Length": str(end - start + 1)}
    if match:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(chunks(), status_code=206 if match else 200, headers=headers, media_type={".webm":"video/webm", ".ts":"video/mp2t"}.get(path.suffix, "video/mp4"))


if __name__ == "__main__":
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    print(f"ATRIUM_FIXTURE_PORT={sock.getsockname()[1]}", flush=True)
    uvicorn.Server(uvicorn.Config(app, log_level="error")).run(sockets=[sock])
