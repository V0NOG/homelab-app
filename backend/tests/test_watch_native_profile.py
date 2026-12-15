"""Native negotiation against fake Jellyfin; no device/production access."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from app.auth import jwt
from app.routers import watch
from test_watch_player import _client, STREAMS

PATH = "/api/v1/watch/items/item0001/play"
CAPS = {
    "kind": "android-media3", "containers": ["mkv", "mp4"],
    "video_codecs": [{"codec": "hevc", "max_height": 2160, "profiles": ["main10"]}],
    "audio_codecs": ["eac3", "aac"], "max_audio_channels": 6,
    "max_bitrate": 40_000_000, "subtitles": ["srt", "pgs"], "switches_audio_in_file": True,
}


@pytest.fixture
def setup(monkeypatch, tmp_path):
    client, headers, calls = _client(monkeypatch, direct=True, library_viewers=("viewer-1", "viewer-2"))
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    monkeypatch.setattr(watch, "_SESSIONS", {})
    return client, headers, calls


def test_native_profile_and_browser_are_isolated(setup):
    client, headers, calls = setup
    baseline = deepcopy(watch.BROWSER_DEVICE_PROFILE)
    native = client.post(PATH, headers=headers, json={"client": CAPS, "start_seconds": 123.456}).json()
    assert native["kind"] == "file"
    assert native["start_seconds"] == 123.456
    assert native["playback"] == {"client": "android-media3", "method": "direct_play",
                                  "reason": "jellyfin_direct_play", "switches_audio_in_file": False,
                                  "subtitle_delivery": "external_vtt"}
    assert native["url"].startswith("/api/v1/watch/stream/")
    assert [s["index"] for s in native["subtitles"]] == [3]
    body = next(b for _, p, b in calls if p.endswith("PlaybackInfo"))
    assert body["UserId"] == "viewer-1"
    assert body["StartTimeTicks"] == 0  # Client seeks within the full media timeline.
    assert body["EnableDirectStream"] is False
    assert body["DeviceProfile"]["DirectPlayProfiles"][0]["VideoCodec"] == "hevc"
    assert body["DeviceProfile"]["CodecProfiles"][0]["Conditions"] == [
        {"Condition": "LessThanEqual", "Property": "Height", "Value": "2160", "IsRequired": True},
        {"Condition": "EqualsAny", "Property": "VideoProfile", "Value": "main 10", "IsRequired": True},
    ]
    assert body["DeviceProfile"]["CodecProfiles"][1]["Conditions"][0]["Value"] == "6"
    assert body["DeviceProfile"]["MaxStaticBitrate"] == 40_000_000
    other = jwt.create_token({"sub": "other", "jellyfin_id": "viewer-2", "role": "user"})
    browser = client.post(PATH, headers={"Authorization": f"Bearer {other}"}, json={}).json()
    assert "playback" not in browser
    assert browser["token"] != native["token"]
    assert [b for _, p, b in calls if p.endswith("PlaybackInfo")][-1]["DeviceProfile"] == baseline
    assert watch.BROWSER_DEVICE_PROFILE == baseline
    assert client.post("/api/v1/watch/progress", headers={"Authorization": f"Bearer {other}"},
                       json={"token": native["token"], "position": 200, "event": "checkpoint"}).status_code == 403


@pytest.mark.parametrize("change", [
    {"kind": "browser"}, {"containers": []}, {"containers": ["mkv"] * 7},
    {"containers": ["mkv", "mkv"]}, {"containers": ["http://private"]},
    {"video_codecs": [{"codec": "hevc", "max_height": 4321}]},
    {"video_codecs": [{"codec": "hevc", "max_height": 2160, "profiles": ["bogus"]}]},
    {"max_audio_channels": True}, {"max_audio_channels": 9}, {"max_audio_channels": "6"},
    {"max_bitrate": 120_000_001}, {"max_bitrate": 0}, {"audio_codecs": []},
    {"audio_codecs": ["aac,mp3"]}, {"subtitles": ["unknown"]},
    {"switches_audio_in_file": "true"}, {"DeviceProfile": {}},
])
def test_invalid_client_has_no_jellyfin_or_session_side_effects(setup, change):
    client, headers, calls = setup
    assert client.post(PATH, headers=headers, json={"client": {**CAPS, **change}}).status_code == 422
    assert calls == []
    assert watch._SESSIONS == {}


@pytest.mark.parametrize("value", [None, [], "android-media3", 42])
def test_client_must_be_object(setup, value):
    client, headers, calls = setup
    assert client.post(PATH, headers=headers, json={"client": value}).status_code == 422
    assert not calls


def test_native_auth_still_required(setup):
    client, headers, calls = setup
    assert client.post(PATH, json={"client": CAPS}).status_code == 401
    foreign = jwt.create_token({"sub": "denied", "jellyfin_id": "denied", "role": "user"})
    assert client.post(PATH, headers={"Authorization": f"Bearer {foreign}"}, json={"client": CAPS}).status_code == 404
    assert not any(p.endswith("PlaybackInfo") for _, p, _ in calls)


def test_native_quality_and_alternate_audio_keep_hls(setup):
    client, headers, calls = setup
    for extra in ({"audio_index": 2}, {"quality": "720p"}):
        response = client.post(PATH, headers=headers, json={"client": CAPS, **extra}).json()
        assert response["kind"] == "hls"
        assert response["playback"]["method"] == "hls"
        assert watch._SESSIONS[response["token"]].encoding is None
        if "audio_index" in extra:
            assert next(a["index"] for a in response["audio"] if a["selected"]) == 2
    body = [b for _, p, b in calls if p.endswith("PlaybackInfo")][-1]
    assert body["MaxStreamingBitrate"] == 4_000_000
    low = {**CAPS, "max_bitrate": 1_000_000}
    client.post(PATH, headers=headers, json={"client": low, "quality": "1080p"})
    body = [b for _, p, b in calls if p.endswith("PlaybackInfo")][-1]
    assert body["MaxStreamingBitrate"] == 1_000_000


@pytest.mark.parametrize("default_audio", [1, 2])
def test_native_source_selection_and_default_audio_renegotiation(setup, monkeypatch, default_audio):
    client, headers, calls = setup
    requests = []

    async def playback(path, body=None, **params):
        if not path.endswith("PlaybackInfo"):
            return 204, None
        requests.append(body)
        fallback = {"Id": "fallback", "TranscodingUrl": "/videos/item0001/master.m3u8?AudioStreamIndex=1", "MediaStreams": STREAMS}
        native = {"Id": "native02", "SupportsDirectPlay": True, "MediaStreams": STREAMS, "DefaultAudioStreamIndex": default_audio}
        if body["EnableDirectPlay"]:
            # Fake Jellyfin only declares the MKV/HEVC source compatible for the native profile.
            sources = [fallback, native] if body["DeviceProfile"]["Name"] == "Atrium Android Media3" else [fallback]
        else:
            assert body["MediaSourceId"] == "native02"
            sources = [{**native, "SupportsDirectPlay": False,
                        "TranscodingUrl": "/videos/item0001/master.m3u8?AudioStreamIndex=2"}]
        return 200, {"MediaSources": sources}

    monkeypatch.setattr(watch, "_post", playback)
    browser = client.post(PATH, headers=headers, json={}).json()
    assert browser["kind"] == "hls"
    native = client.post(PATH, headers=headers, json={"client": CAPS}).json()
    assert len(requests) == (3 if default_audio == 2 else 2)
    assert native["kind"] == ("hls" if default_audio == 2 else "file")
    assert watch._SESSIONS[native["token"]].media_source_id == "native02"
    assert next(a["index"] for a in native["audio"] if a["selected"]) == default_audio
    assert requests[-1]["DeviceProfile"]["Name"] == "Atrium Android Media3"
