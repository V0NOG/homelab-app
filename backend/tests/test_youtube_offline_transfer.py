import asyncio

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
