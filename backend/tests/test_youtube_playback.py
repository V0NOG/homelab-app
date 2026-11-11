import time

import pytest
from fastapi import HTTPException

from app.services import youtube_playback as playback


def test_hls_rewrite_keeps_googlevideo_urls_on_the_server():
    text = "#EXTM3U\n#EXTINF:5.0,\n/video.ts?sig=private\n#EXT-X-ENDLIST\n"
    playlist, segments = playback.rewrite_playlist(text, "https://manifest.googlevideo.com/index.m3u8")
    assert "segments/0.ts" in playlist
    assert "private" not in playlist
    assert segments == ("https://manifest.googlevideo.com/video.ts?sig=private",)


@pytest.mark.parametrize("target", [
    "http://media.googlevideo.com/video.ts", "https://googlevideo.com.example/video.ts",
    "https://media.googlevideo.com:8000/video.ts", "https://127.0.0.1/video.ts",
])
def test_hls_rewrite_rejects_other_media_destinations(target):
    with pytest.raises(HTTPException):
        playback.rewrite_playlist(f"#EXTM3U\n{target}\n#EXT-X-ENDLIST", "https://manifest.googlevideo.com/a")


def test_encrypted_or_live_playlists_are_not_opened():
    with pytest.raises(HTTPException):
        playback.rewrite_playlist("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key\"\n/segment\n#EXT-X-ENDLIST",
                                  "https://manifest.googlevideo.com/a")
    with pytest.raises(HTTPException):
        playback.rewrite_playlist("#EXTM3U\n/segment", "https://manifest.googlevideo.com/a")


def test_only_session_owner_can_stop_it(monkeypatch):
    token = "A" * 32
    active = playback.Session("owner", time.monotonic() + 100, "playlist", {}, {})
    monkeypatch.setattr(playback, "_sessions", {token: active})
    playback.close(token, "other")
    assert playback.session(token) is active
    playback.close(token, "owner")
    with pytest.raises(HTTPException) as error:
        playback.session(token)
    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_split_hls_builds_one_master_with_local_audio_and_video(monkeypatch):
    import httpx

    async def resolve(binary, video_id):
        return {"requested_formats": [
            {"protocol": "m3u8_native", "vcodec": "avc1.640028", "url": "https://manifest.googlevideo.com/v"},
            {"protocol": "m3u8_native", "url": "https://manifest.googlevideo.com/a"},
        ]}

    async def get(client, url, headers):
        return httpx.Response(200, text="#EXTM3U\n#EXTINF:5,\n/segment\n#EXT-X-ENDLIST\n",
                              request=httpx.Request("GET", url))

    monkeypatch.setattr(playback, "_resolve", resolve)
    monkeypatch.setattr(playback, "_get", get)
    monkeypatch.setattr(playback, "_sessions", {})
    data = await playback.open_session("yt-dlp", "dQw4w9WgXcQ", "owner")
    active = playback.session(data["token"])
    assert 'URI="audio.m3u8"' in active.playlist
    assert 'AUDIO="audio"' in active.playlist
    assert "video.m3u8" in active.playlist
    assert "audio/segments/0.aac" in playback.track_data(active, "audio")[0]
    assert "video/segments/0.ts" in playback.track_data(active, "video")[0]
