import asyncio
import time

import pytest

from app.services.music import ytdlp


@pytest.mark.asyncio
async def test_preview_resolution_coalesces_and_caches(monkeypatch):
    calls = 0

    def fake_resolve(url: str):
        nonlocal calls
        calls += 1
        time.sleep(0.03)
        return {"audio_url": f"https://audio.example/{url.rsplit('=', 1)[-1]}.m4a"}

    url = "https://www.youtube.com/watch?v=preview1234"
    ytdlp._PREVIEW_CACHE.clear()
    ytdlp._PREVIEW_INFLIGHT.clear()
    monkeypatch.setattr(ytdlp, "_audio_url_sync", fake_resolve)

    first, second = await asyncio.gather(
        ytdlp.resolve_audio_url(url),
        ytdlp.resolve_audio_url(url),
    )
    third = await ytdlp.resolve_audio_url(url)

    assert first == second == third
    assert calls == 1

    ytdlp._PREVIEW_CACHE.clear()
    ytdlp._PREVIEW_INFLIGHT.clear()
