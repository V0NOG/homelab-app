"""Prepare a portable copy for PiMedia's device-local video downloads."""
import asyncio
import os
import signal
import secrets
import json
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.services.youtube_playback import VIDEO_ID

_slots = asyncio.Semaphore(2)
_max_bytes = 512 * 1024 * 1024
OFFLINE_HEIGHTS = {720, 1080, 1440, 2160}
_BEST_FORMAT = (
    'bestvideo*[vcodec^=avc1][acodec~="^(none|mp4a)"][height<={height}]+bestaudio[acodec^=mp4a]'
    "/best[vcodec^=avc1][acodec^=mp4a][height<={height}]"
)
_HLS_FORMAT = (
    "bestvideo[vcodec^=avc1][height<={height}][protocol^=m3u8]+bestaudio[acodec^=mp4a][protocol^=m3u8]"
    "/best[vcodec^=avc1][acodec^=mp4a][height<={height}][protocol^=m3u8]"
)
_SINGLE_FILE_FORMAT = "best[ext=mp4][vcodec^=avc1][acodec^=mp4a][protocol=https][height<={height}]"


def working_size(folder: Path) -> int:
    size = 0
    for file in folder.iterdir():
        try:
            size += file.stat().st_size
        except FileNotFoundError:
            continue
    return size


async def prepare(binary: str, video_id: str, request: Request, height: int = 1080) -> FileResponse:
    if height not in OFFLINE_HEIGHTS:
        raise HTTPException(400, "Invalid offline video quality.")
    if not VIDEO_ID.fullmatch(video_id):
        raise HTTPException(400, "Invalid YouTube video ID.")
    if _slots.locked():
        raise HTTPException(503, "YouTube downloads are busy. Try again in a moment.")
    folder = TemporaryDirectory(prefix="pimedia-youtube-")
    path = Path(folder.name) / "video.mp4"
    proc = None
    try:
        async with _slots:
            try:
                async with asyncio.timeout(240):
                    for index, selector in enumerate((_BEST_FORMAT, _HLS_FORMAT, _SINGLE_FILE_FORMAT)):
                        if await request.is_disconnected():
                            raise HTTPException(499, "The device disconnected.")
                        attempt = Path(folder.name) / str(index)
                        attempt.mkdir()
                        path = attempt / "video.mp4"
                        try:
                            proc = await asyncio.create_subprocess_exec(
                                binary, "--ignore-config", "--js-runtimes", "node", "--no-playlist",
                                "--match-filter", "!is_live & live_status!=is_upcoming",
                                "--socket-timeout", "10", "--retries", "1", "--fragment-retries", "2",
                                "--max-filesize", str(_max_bytes), "--abort-on-unavailable-fragments",
                                "--format", selector.format(height=height), "--format-sort", "res", "--merge-output-format", "mp4",
                                "--output", str(path), "--", f"https://www.youtube.com/watch?v={video_id}",
                                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
                                start_new_session=True,
                            )
                        except OSError as exc:
                            raise HTTPException(503, "YouTube downloads are unavailable.") from exc
                        while proc.returncode is None:
                            try:
                                await asyncio.wait_for(proc.wait(), 1)
                            except TimeoutError:
                                if await request.is_disconnected():
                                    raise HTTPException(499, "The device disconnected.")
                                if working_size(attempt) > _max_bytes * 2:
                                    raise HTTPException(413, "This video is too large to save offline.")
                        if proc.returncode == 0 and path.is_file() and path.stat().st_size:
                            break
            except TimeoutError as exc:
                raise HTTPException(504, "YouTube took too long to prepare this video.") from exc
        if proc.returncode or not path.is_file() or not path.stat().st_size:
            raise HTTPException(422, "YouTube could not deliver a compatible offline copy for this video.")
        if path.stat().st_size > _max_bytes:
            raise HTTPException(413, "This video is too large to save offline.")
        probe = await asyncio.create_subprocess_exec(
            "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,height",
            "-of", "json", str(path), stdout=asyncio.subprocess.PIPE,
        )
        output, _ = await probe.communicate()
        streams = json.loads(output).get("streams", [])
        actual = next((int(stream.get("height") or 0) for stream in streams
                       if stream.get("codec_type") == "video" and stream.get("codec_name") == "h264"), 0)
        has_aac = any(stream.get("codec_type") == "audio" and stream.get("codec_name") == "aac"
                      for stream in streams)
        if probe.returncode or not 0 < actual <= height or not has_aac:
            raise HTTPException(422, "The prepared video could not be verified for offline playback.")
        return FileResponse(path, media_type="video/mp4", filename=f"{video_id}.mp4",
                            headers={"Cache-Control": "private, no-store", "X-PiMedia-Video-Codecs": "h264,aac", "X-PiMedia-Video-Height": str(actual)}, background=BackgroundTask(folder.cleanup))
    except BaseException:
        if proc and proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()
        folder.cleanup()
        raise


_jobs = {}
_job_deadlines = {}
_JOB_IDLE_TTL = 600


def _touch_job(key):
    # Renew on status/range requests so a slow phone can finish its transfer.
    _job_deadlines[key] = time.monotonic() + _JOB_IDLE_TTL


async def _expire_idle(key, task):
    if _jobs.get(key) is not task:
        return
    remaining = _job_deadlines.get(key, 0) - time.monotonic()
    if remaining > 0:
        asyncio.get_running_loop().call_later(
            remaining, lambda: asyncio.create_task(_expire_idle(key, task)))
        return
    await _expire(key, task)



async def _expire(key, task):
    job = _jobs.pop(key, None)
    _job_deadlines.pop(key, None)
    if job is None:
        return
    if not task.done():
        task.cancel()
    result = await asyncio.gather(task, return_exceptions=True)
    if isinstance(result[0], FileResponse):
        await result[0].background()


class _BackgroundDevice:
    async def is_disconnected(self):
        return False


def start(binary, video_id, owner, height):
    if height not in OFFLINE_HEIGHTS or not VIDEO_ID.fullmatch(video_id):
        raise HTTPException(400, "Invalid YouTube video or download quality.")
    if len(_jobs) >= 12 or sum(key[0] == owner for key in _jobs) >= 3:
        raise HTTPException(503, "Too many offline videos are being prepared.")
    token = secrets.token_urlsafe(24)
    key = (owner, token)
    task = asyncio.create_task(prepare(binary, video_id, _BackgroundDevice(), height))
    _jobs[key] = task
    _touch_job(key)
    asyncio.get_running_loop().call_later(_JOB_IDLE_TTL, lambda: asyncio.create_task(_expire_idle(key, task)))
    return {"token": token}


def job(owner, token):
    task = _jobs.get((owner, token))
    if task is None:
        raise HTTPException(404, "This offline download has expired. Restart it.")
    _touch_job((owner, token))
    return task


def status(owner, token):
    task = job(owner, token)
    if not task.done():
        return {"ready": False}
    prepared = task.result()
    return {"ready": True, "height": int(prepared.headers["X-PiMedia-Video-Height"])}


def take(owner, token):
    task = job(owner, token)
    if not task.done():
        raise HTTPException(409, "This offline download is still preparing.")
    prepared = task.result()
    return FileResponse(prepared.path, media_type=prepared.media_type, headers=dict(prepared.headers))


async def cancel(owner, token):
    task = _jobs.get((owner, token))
    if task is not None:
        await _expire((owner, token), task)
