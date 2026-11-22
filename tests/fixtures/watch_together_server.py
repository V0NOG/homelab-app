"""Loopback-only browser fixture using the real Watch Together routes/service.

Run with a Python environment containing backend test dependencies. No media
provider, real account or application background worker is started.
"""
import socket
import asyncio
import os
import re
import tempfile
import wave
from pathlib import Path
from types import SimpleNamespace

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse, FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from app.routers import watch
from app.routers import watch_together as router
from app.services import watch_together as rooms

app = FastAPI()
networks = {}
history = {}
first_episode, second_episode, third_episode = "e" * 32, "b" * 32, "c" * 32
series_id = "d" * 32
episodes = [first_episode, second_episode, third_episode]
scratch = tempfile.TemporaryDirectory()
frontend = Path(__file__).resolve().parents[2] / "frontend"
media_file = Path(scratch.name) / "episode.wav"
with wave.open(str(media_file), "wb") as wav:
    wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
    wav.writeframes(b"\x00" * (120 * 8000 * 2))


def claims(req: Request):
    user = req.headers.get("authorization", "").removeprefix("Bearer ")
    if user not in {"host", "guest", "other"}:
        raise HTTPException(401, "Fixture account required")
    return {"sub": user, "jellyfin_id": user, "name": user.title()}


def episode_row(uid, item_id):
    number = episodes.index(item_id) + 1
    return {"Id": item_id, "Type": "Episode", "Name": f"Episode {number}", "SeriesId": series_id,
            "SeriesName": "Fixture show", "ParentIndexNumber": 1, "IndexNumber": number,
            "RunTimeTicks": 120 * watch.TICKS, "UserData": history.get((uid, item_id), {}).copy()}


async def item(path, **params):
    parts = path.strip("/").split("/")
    uid = parts[1] if parts[0] == "Users" else params.get("UserId")
    if path.endswith("/Items/Resume"):
        rows = [episode_row(uid, item_id) for item_id in episodes]
        return {"Items": sorted(rows, key=lambda row: row["UserData"].get("LastPlayedDate", ""), reverse=True)}
    if path == "/Shows/NextUp":
        following = next((item_id for item_id in episodes if not history.get((uid, item_id), {}).get("Played")), None)
        return {"Items": [episode_row(uid, following)] if following else []}
    if path == f"/Shows/{series_id}/Episodes":
        return {"Items": [episode_row(uid, item_id) for item_id in episodes]}
    if path.startswith("/MediaSegments/"):
        return {"Items": [{"Type": "Outro", "StartTicks": 110 * watch.TICKS, "EndTicks": 120 * watch.TICKS}]}
    if len(parts) > 1 and parts[-2] == "Items":
        item_id = parts[-1]
        return episode_row(uid, item_id) if item_id in episodes else {"Id": item_id, "Type": "Movie", "Name": "Fixture video"}
    return {"Items": []}


async def history_post(path, body=None, **params):
    if path.endswith("/PlaybackInfo"):
        source = {"Id": "fixture-source", "SupportsDirectPlay": True,
                  "MediaStreams": [{"Type": "Audio", "Index": 1, "Language": "eng"}],
                  "DefaultAudioStreamIndex": 1, "RunTimeTicks": 120 * watch.TICKS}
        return 200, {"PlaySessionId": "fixture-play", "MediaSources": [source]}
    return 204, None


async def history_write(method, path, params, body=None, **options):
    parts = path.strip("/").split("/")
    data = history.setdefault((params.get("userId"), parts[1]), {})
    if parts[0] == "UserPlayedItems":
        data.update(Played=method == "POST", PlaybackPositionTicks=0)
    elif path.endswith("/UserData"):
        data.update(body)
    return 204


router.require_auth = claims
rooms.jellyfin._get = item
app.include_router(router.router, prefix="/rooms")
watch.require_auth = claims
watch._configured = lambda: True
watch._post = history_post
watch._send = history_write
watch.jf._headers = lambda: {}
watch.user_preferences.get_settings = lambda: SimpleNamespace(app_user_data_dir=Path(scratch.name))
app.include_router(watch.router, prefix="/api/v1/watch")


@app.get("/Videos/{item_id}/stream")
def history_media(item_id: str):
    return FileResponse(media_file, media_type="audio/wav")


@app.get("/history-player", response_class=HTMLResponse)
def history_player():
    source = (frontend / "index.html").read_text()
    player = source[source.index('<dialog id="watchTogetherDialog"'):source.index('<section class="jamOverlay"')]
    return """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/watch.css"><style>[x-cloak]{display:none!important}</style>
    <script src="/js/api.js"></script><script src="/js/views/watch.js"></script><script src="/js/watch-together.js"></script>
    <script>document.addEventListener('alpine:init', () => {
      Alpine.store('app', {authed: true, user: {id: localStorage.hl_token}});
      Alpine.store('previewPlayer', {pauseForVideo() {}});
    });</script><script defer src="/vendor/alpine-3.14.1.min.js"></script>""" + player


@app.post("/reset")
def reset():
    rooms._rooms.clear()
    networks.clear()
    watch._SESSIONS.clear()
    history.clear()
    for path in (Path(scratch.name) / "user_preferences").glob("watch-playback-*.json"):
        path.unlink()
    history["host", first_episode] = {"PlaybackPositionTicks": 12 * watch.TICKS, "LastPlayedDate": "2000-01-01"}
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


for folder in ("js", "css", "vendor"):
    app.mount(f"/{folder}", StaticFiles(directory=frontend / folder), name=folder)


if __name__ == "__main__":
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    watch.jf._base = lambda: f"http://127.0.0.1:{sock.getsockname()[1]}"
    print(f"ATRIUM_FIXTURE_PORT={sock.getsockname()[1]}", flush=True)
    uvicorn.Server(uvicorn.Config(app, log_level="error")).run(sockets=[sock])
