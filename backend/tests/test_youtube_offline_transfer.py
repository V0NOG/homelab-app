import asyncio
import json
from pathlib import Path

import pytest
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.services import youtube_offline as offline


@pytest.mark.asyncio
async def test_active_transfer_does_not_expire_on_original_deadline(monkeypatch, tmp_path):
    clock = [0]
    monkeypatch.setattr(offline, "_jobs", {})
    monkeypatch.setattr(offline, "_job_deadlines", {})
    monkeypatch.setattr(offline, "time", type("Clock", (), {"monotonic": lambda: clock[0]}))
    video = tmp_path / "video.mp4"
    video.write_bytes(b"mp4")

    async def prepare(*args):
        return FileResponse(video, media_type="video/mp4", background=BackgroundTask(video.unlink))

    monkeypatch.setattr(offline, "prepare", prepare)
    key = ("owner", offline.start("yt-dlp", "aqz-KE-bpKQ", "owner", 1080)["token"])
    task = offline._jobs[key]
    await task
    clock[0] = 590
    assert offline.take(*key).path == video
    clock[0] = 600
    await offline._expire_idle(key, task)
    assert video.exists()
    clock[0] = 1190
    await offline._expire_idle(key, task)
    assert key not in offline._jobs
    assert not video.exists()


@pytest.mark.asyncio
async def test_offline_download_accepts_verified_video_below_ceiling(monkeypatch):
    requested = 1080
    actual = 360

    class Process:
        returncode = 0

        async def communicate(self):
            return json.dumps({"streams": [
                {"codec_type": "video", "codec_name": "h264", "height": actual},
                {"codec_type": "audio", "codec_name": "aac"},
            ]}).encode(), None

    async def spawn(binary, *args, **kwargs):
        if binary == "yt-dlp":
            assert f"[height<={requested}]" in args[args.index("--format") + 1]
            Path(args[args.index("--output") + 1]).write_bytes(b"sample")
        return Process()

    monkeypatch.setattr(offline.asyncio, "create_subprocess_exec", spawn)
    key = ("owner", offline.start("yt-dlp", "aqz-KE-bpKQ", "owner", requested)["token"])
    await offline._jobs[key]
    try:
        assert offline.status(*key) == {"ready": True, "height": actual}
        assert offline.take(*key).headers["X-PiMedia-Video-Height"] == str(actual)
    finally:
        await offline.cancel(*key)
