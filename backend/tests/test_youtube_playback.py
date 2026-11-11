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
    active = playback.Session("owner", time.monotonic() + 100, "playlist", (), {})
    monkeypatch.setattr(playback, "_sessions", {token: active})
    playback.close(token, "other")
    assert playback.session(token) is active
    playback.close(token, "owner")
    with pytest.raises(HTTPException) as error:
        playback.session(token)
    assert error.value.status_code == 404
