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

    async def resolve(binary, video_id, height):
        assert height == 1080
        return {"requested_formats": [
            {"protocol": "m3u8_native", "vcodec": "avc1.640028", "url": "https://manifest.googlevideo.com/v"},
            {"protocol": "m3u8_native", "url": "https://manifest.googlevideo.com/a"},
        ], "subtitles": {"en": [
            {"ext": "vtt", "url": "https://www.youtube.com/api/timedtext?lang=en&fmt=vtt", "name": "English"},
        ]}, "automatic_captions": {
            "en-orig": [{"ext": "vtt", "url": "https://www.youtube.com/api/timedtext?lang=en&kind=asr&fmt=vtt", "name": "English (Original)"}],
            "fr": [{"ext": "vtt", "url": "https://www.youtube.com/api/timedtext?lang=en&tlang=fr&fmt=vtt"}],
            "es": [{"ext": "vtt", "url": "https://unrelated.example/api/timedtext"}],
        }}

    async def get(client, url, headers, **options):
        if options.get("validate_url") is playback.caption_url:
            return httpx.Response(200, text="WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nHello\n")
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

    assert [track["label"] for track in data["subtitles"]] == ["English", "English (auto-generated)"]
    assert data["subtitles"][0]["url"] == f'/api/v1/youtube/playback/{data["token"]}/captions/0.vtt'
    response = await playback.caption(data["token"], 1)
    assert response.body.startswith(b"WEBVTT")
    assert response.headers["cache-control"] == "private, no-store"
    with pytest.raises(HTTPException) as error:
        await playback.caption(data["token"], 2)
    assert error.value.status_code == 404


def test_storyboard_accepts_signed_youtube_sheets_and_picks_sharper_tiles():
    video_id = "aqz-KE-bpKQ"
    url = f"https://i.ytimg.com/sb/{video_id}/storyboard3_L2/M0.jpg?sqp=abc==&sigh=rs$signature"
    sheet = {"protocol": "mhtml", "width": 160, "height": 90, "columns": 5, "rows": 5,
             "fps": 0.2, "fragments": [{"url": url}]}
    smaller = {**sheet, "width": 80, "height": 45}
    offsite = {**sheet, "width": 320, "fragments": [{"url": url.replace("i.ytimg.com", "example.com")}]}

    assert playback.storyboard({"formats": [smaller, sheet, offsite]}, video_id) == {
        "width": 160, "height": 90, "cols": 5, "rows": 5, "interval": 5,
        "count": 25, "sheets": [url],
    }


@pytest.mark.asyncio
async def test_playback_tries_hd_before_sd_and_bypasses_cache_on_retry(monkeypatch):
    from collections import OrderedDict

    hd_hls = {"format_id": "a", "height": 1080, "protocol": "m3u8_native", "vcodec": "avc1.640028",
              "acodec": "mp4a.40.2", "url": "https://manifest.googlevideo.com/hd"}
    hd_video = {**hd_hls, "format_id": "b", "protocol": "https", "acodec": "none",
                "url": "https://media.googlevideo.com/video"}
    audio = {"format_id": "c", "protocol": "https", "vcodec": "none", "acodec": "mp4a.40.2",
             "url": "https://media.googlevideo.com/audio"}
    sd = {**hd_hls, "format_id": "d", "height": 360, "url": "https://manifest.googlevideo.com/sd"}
    resolved = []
    probes = []

    async def resolve(*key):
        resolved.append(key)
        return {**sd, "formats": [audio, sd, hd_hls, hd_video]}

    async def prepare(info, formats):
        probes.append(formats)
        if formats == [hd_hls]:
            raise HTTPException(502, "Upstream manifest unavailable")
        return "", True, {}, {}, {}

    monkeypatch.setattr(playback, "_sources", OrderedDict())
    monkeypatch.setattr(playback, "_source_tasks", {})
    monkeypatch.setattr(playback, "_resolve", resolve)
    monkeypatch.setattr(playback, "_prepare_source", prepare)
    monkeypatch.setattr(playback, "_sessions", {})
    for fresh in [False, False, True]:
        result = await playback.open_session("yt-dlp", "aqz-KE-bpKQ", "viewer", fresh=fresh)
        assert result["height"] == 1080
    assert len(resolved) == 2
    assert probes == [[hd_hls], [hd_video, audio]] * 2


@pytest.mark.asyncio
async def test_youtube_recovery_tries_another_1080p_source(monkeypatch):
    import httpx

    first = {"format_id": "first", "height": 1080, "protocol": "m3u8_native", "vcodec": "avc1.640028",
             "acodec": "mp4a.40.2", "url": "https://manifest.googlevideo.com/first.m3u8"}
    second = {**first, "format_id": "second", "url": "https://manifest.googlevideo.com/second.m3u8"}
    unavailable = False

    async def resolve(*args):
        return {**first, "formats": [second, first]}

    async def get(client, url, headers, *, stream=False, **options):
        if not stream:
            return httpx.Response(200, text=f"#EXTM3U\n#EXTINF:5,\n/{url.split('/')[-1]}.ts\n#EXT-X-ENDLIST\n",
                                  request=httpx.Request("GET", url))
        if unavailable and "/first." in url:
            raise HTTPException(502, "Source rejected the request")
        return httpx.Response(200, content=b"segment")

    monkeypatch.setattr(playback, "_sources", playback.OrderedDict())
    monkeypatch.setattr(playback, "_source_tasks", {})
    monkeypatch.setattr(playback, "_sessions", {})
    monkeypatch.setattr(playback, "_resolve", resolve)
    monkeypatch.setattr(playback, "_get", get)
    initial = await playback.open_session("yt-dlp", "aqz-KE-bpKQ", "viewer")
    recovered = await playback.open_session("yt-dlp", "aqz-KE-bpKQ", "viewer", fresh=True, avoid=initial["source_id"])
    assert recovered["source_id"] != initial["source_id"]
    assert recovered["height"] == initial["height"] == 1080

    unavailable = True
    result = await playback.open_session("yt-dlp", "aqz-KE-bpKQ", "viewer", fresh=True)
    assert result["source_id"] == recovered["source_id"]
    assert result["height"] == 1080


@pytest.mark.asyncio
async def test_members_only_error_is_permanent_and_safe_to_hide(monkeypatch):
    class Process:
        returncode = 1

        async def communicate(self):
            return b"", b"Join this channel to get access to members-only content"

    async def process(*args, **kwargs):
        return Process()

    monkeypatch.setattr(playback.asyncio, "create_subprocess_exec", process)
    with pytest.raises(HTTPException) as error:
        await playback._resolve("yt-dlp", "aaaaaaaaaaa", 1080)
    assert error.value.status_code == 422
    assert error.value.detail == {
        "code": "YOUTUBE_RESTRICTED",
        "message": "This YouTube video is for channel members.",
    }


@pytest.mark.asyncio
async def test_media_dns_failure_reports_why_public_video_cannot_start(monkeypatch):
    import socket
    import httpx

    async def resolve(*args):
        return {"protocol": "https", "height": 1080, "url": "https://media.googlevideo.com/video"}

    async def prepare(*args):
        try:
            raise socket.gaierror(socket.EAI_NONAME, "hostname unknown")
        except socket.gaierror:
            raise httpx.ConnectError("resolver failed") from None

    monkeypatch.setattr(playback, "_sources", playback.OrderedDict())
    monkeypatch.setattr(playback, "_source_tasks", {})
    monkeypatch.setattr(playback, "_resolve", resolve)
    monkeypatch.setattr(playback, "_prepare_source", prepare)
    with pytest.raises(HTTPException) as error:
        await playback.open_session("yt-dlp", "aqz-KE-bpKQ", "viewer")
    assert error.value.status_code == 502
    assert error.value.detail["code"] == "YOUTUBE_MEDIA_DNS"


@pytest.mark.asyncio
async def test_playback_waits_for_both_hd_tracks_before_requesting_media(monkeypatch):
    from types import SimpleNamespace

    now = 100.5
    hd_video = {"format_id": "video", "protocol": "https", "height": 1080, "vcodec": "avc1.640028",
                "acodec": "none", "url": "https://media.googlevideo.com/video", "available_at": 104}
    audio = {"format_id": "audio", "protocol": "https", "vcodec": "none", "acodec": "mp4a.40.2",
             "url": "https://media.googlevideo.com/audio", "available_at": 106}
    sd = {**hd_video, "format_id": "progressive", "height": 360, "acodec": "mp4a.40.2",
          "url": "https://media.googlevideo.com/progressive", "available_at": None}
    waits = []
    probes = []

    async def resolve(*args):
        return {"requested_formats": [hd_video, audio], "formats": [hd_video, audio, sd]}

    async def sleep(seconds):
        nonlocal now
        waits.append(seconds)
        now += seconds

    async def prepare(info, formats):
        probes.append(formats)
        if formats == [hd_video, audio] and now < audio["available_at"]:
            raise HTTPException(502, "YouTube's media server returned HTTP 403.")
        return "", True, {}, {}, {}

    monkeypatch.setattr(playback, "time", SimpleNamespace(time=lambda: now, monotonic=time.monotonic))
    monkeypatch.setattr(playback.asyncio, "sleep", sleep)
    monkeypatch.setattr(playback, "_sources", playback.OrderedDict())
    monkeypatch.setattr(playback, "_source_tasks", {})
    monkeypatch.setattr(playback, "_sessions", {})
    monkeypatch.setattr(playback, "_resolve", resolve)
    monkeypatch.setattr(playback, "_prepare_source", prepare)
    result = await playback.open_session("yt-dlp", "e6MENpOuRC0", "viewer")
    assert waits == [5.5]
    assert probes == [[hd_video, audio]]
    assert result["height"] == 1080


@pytest.mark.asyncio
async def test_media_error_reports_upstream_status_without_signed_url():
    import httpx

    url = "https://media.googlevideo.com/video?sig=private"
    transport = httpx.MockTransport(lambda request: httpx.Response(403))
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(HTTPException) as error:
            await playback._get(client, url, {}, stream=True)
    assert error.value.status_code == 502
    assert error.value.detail == "YouTube's media server returned HTTP 403."


@pytest.mark.asyncio
async def test_strict_hd_never_reuses_sd_cache_or_falls_back_after_hd_failure(monkeypatch):
    from collections import OrderedDict
    hd = {'height':1080, 'protocol':'https', 'vcodec':'avc1.640028', 'acodec':'mp4a.40.2', 'url':'https://media.googlevideo.com/hd'}
    sd = {**hd, 'height':360, 'url':'https://media.googlevideo.com/sd'}
    healthy = [False]
    async def resolve(*args):
        return {**sd, 'formats':[sd, hd]}
    async def prepare(info, formats):
        if formats[0]['height']==1080 and not healthy[0]:
            raise HTTPException(502, 'HD unavailable')
        return formats[0]['url'], False, {}, {}, {}
    monkeypatch.setattr(playback, '_resolve', resolve)
    monkeypatch.setattr(playback, '_prepare_source', prepare)
    monkeypatch.setattr(playback, '_sources', OrderedDict())
    monkeypatch.setattr(playback, '_source_tasks', {})
    monkeypatch.setattr(playback, '_sessions', {})
    assert (await playback.open_session('yt-dlp','aqz-KE-bpKQ','viewer'))['height']==360
    with pytest.raises(HTTPException) as err:
        await playback.open_session('yt-dlp','aqz-KE-bpKQ','viewer',strict=True)
    assert err.value.status_code==502
    healthy[0]=True
    assert (await playback.open_session('yt-dlp','aqz-KE-bpKQ','viewer',strict=True))['height']==1080
    assert (await playback.open_session('yt-dlp','aqz-KE-bpKQ','viewer'))['height']==360


@pytest.mark.asyncio
async def test_room_reuses_recent_validated_hd_with_separate_viewer_sessions(monkeypatch):
    from collections import OrderedDict
    hd = {'height': 1080, 'protocol': 'https', 'vcodec': 'avc1.640028',
          'acodec': 'mp4a.40.2', 'url': 'https://media.googlevideo.com/hd'}
    calls = []

    async def resolve(*args):
        calls.append(args)
        if len(calls) > 1:
            raise HTTPException(502, 'YouTube verification required')
        return {**hd, 'formats': [hd]}

    async def prepare(info, formats):
        return formats[0]['url'], False, {}, {}, {}

    monkeypatch.setattr(playback, '_resolve', resolve)
    monkeypatch.setattr(playback, '_prepare_source', prepare)
    monkeypatch.setattr(playback, '_sources', OrderedDict())
    monkeypatch.setattr(playback, '_source_tasks', {})
    monkeypatch.setattr(playback, '_sessions', {})
    host = await playback.open_session('yt-dlp', 'aqz-KE-bpKQ', 'host')
    guest = await playback.open_session('yt-dlp', 'aqz-KE-bpKQ', 'guest', strict=True)
    assert len(calls) == 1
    assert guest['height'] == 1080
    assert guest['token'] != host['token']
    playback.close(host['token'], 'host')
    assert playback.session(guest['token']).owner == 'guest'
    key = ('yt-dlp', 'aqz-KE-bpKQ', 1080)
    source = playback._sources[key][1]
    # Explicit recovery must not keep handing back a known-failed source.
    with pytest.raises(HTTPException):
        await playback.open_session('yt-dlp', 'aqz-KE-bpKQ', 'guest', strict=True, fresh=True)
    assert key not in playback._sources
    # Nor may an expired solo cache mask a source failure.
    playback._sources[key] = (time.monotonic() - 1, source)
    with pytest.raises(HTTPException):
        await playback.open_session('yt-dlp', 'aqz-KE-bpKQ', 'guest', strict=True)
