from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import jwt
from app.routers import watch
from app.services.media import jellyfin as jf

T = 10_000_000
STREAMS = [
    {"Type": "Video", "Index": 0, "Height": 1080},
    {"Type": "Audio", "Index": 1, "Language": "eng", "DisplayTitle": "English", "Channels": 6, "IsDefault": True},
    {"Type": "Audio", "Index": 2, "Language": "jpn", "DisplayTitle": "Japanese", "Channels": 2},
    {"Type": "Subtitle", "Index": 3, "Language": "eng", "DisplayTitle": "English", "Codec": "subrip"},
    {"Type": "Subtitle", "Index": 4, "Language": "eng", "DisplayTitle": "English SDH", "Codec": "pgssub"},
]


def _client(monkeypatch, *, direct: bool):
    settings = SimpleNamespace(jwt_secret="watch-test-secret", jwt_expire_minutes=60,
                               jellyfin_url="http://jf.local:8096", jellyfin_api_key="KEY")
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(watch, "get_settings", lambda: settings)
    monkeypatch.setattr(jf, "get_settings", lambda: settings)
    calls = []

    async def fake_get(path, **params):
        calls.append(("GET", path, params))
        if path.startswith("/Users/viewer-1/Items/"):
            return {"Id": "item0001", "Type": "Episode", "Name": "Pilot", "SeriesId": "series01", "SeriesName": "Show",
                    "RunTimeTicks": 3600 * T, "UserData": {"PlaybackPositionTicks": 600 * T},
                    "MediaSources": [{"Id": "source01"}]}
        if path == "/MediaSegments/item0001":
            return {"Items": [{"Type": "Intro", "StartTicks": 30 * T, "EndTicks": 90 * T}, {"Type": "Unknown", "StartTicks": 0, "EndTicks": 9 * T}]}
        return {"Items": []}

    async def fake_post(path, body=None, **params):
        calls.append(("POST", path, body))
        if path.endswith("/PlaybackInfo"):
            source = {"Id": "source01", "MediaStreams": STREAMS, "DefaultAudioStreamIndex": 1}
            if direct and body.get("EnableDirectPlay"):
                source["SupportsDirectPlay"] = True
            else:
                source["TranscodingUrl"] = f"/videos/item0001/master.m3u8?AudioStreamIndex={body.get('AudioStreamIndex', 1)}&api_key=KEY&PlaySessionId=abc"
            return 200, {"MediaSources": [source], "PlaySessionId": "abc"}
        return 204, None

    monkeypatch.setattr(jf, "_get", fake_get)
    monkeypatch.setattr(watch, "_post", fake_post)

    async def fake_send(method, path, params, body=None):
        calls.append((method, path, body))
        return 204

    monkeypatch.setattr(watch, "_send", fake_send)
    app = FastAPI()
    app.include_router(watch.router, prefix="/api/v1/watch")
    token = jwt.create_token({"sub": "viewer", "jellyfin_id": "viewer-1", "role": "user"})
    return TestClient(app), {"Authorization": f"Bearer {token}"}, calls


def test_play_direct_file_lists_text_subtitles_and_resumes(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, calls = _client(monkeypatch, direct=True)
    res = client.post("/api/v1/watch/items/item0001/play", json={}, headers=headers)
    assert res.status_code == 200
    data = res.json()
    assert data["kind"] == "file"
    assert data["url"].endswith("/file")
    assert data["start_seconds"] == 600
    assert [a["index"] for a in data["audio"]] == [1, 2]
    assert data["audio"][0]["selected"] is True
    # Image subtitles (PGS) cannot become WebVTT and are not offered.
    assert [s["index"] for s in data["subtitles"]] == [3]
    assert data["segments"] == [{"type": "intro", "start": 30.0, "end": 90.0}]
    session = watch._SESSIONS[data["token"]]
    assert "KEY" not in session.locator and session.user == "viewer-1"
    info = next(c for c in calls if c[1].endswith("/PlaybackInfo"))
    assert info[2]["UserId"] == "viewer-1" and info[2]["SubtitleStreamIndex"] == -1


def test_other_audio_track_is_an_hls_stream_without_secrets(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, _ = _client(monkeypatch, direct=True)
    data = client.post("/api/v1/watch/items/item0001/play", json={"audio_index": 2}, headers=headers).json()
    assert data["kind"] == "hls"
    assert [a["index"] for a in data["audio"] if a["selected"]] == [2]
    session = watch._SESSIONS[data["token"]]
    assert "api_key" not in session.locator and "AudioStreamIndex=2" in session.locator


def test_stream_routes_need_a_live_token_and_progress_is_owner_only(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, _ = _client(monkeypatch, direct=True)
    assert client.get("/api/v1/watch/stream/nope/file").status_code == 404
    data = client.post("/api/v1/watch/items/item0001/play", json={}, headers=headers).json()
    other = {"Authorization": "Bearer " + jwt.create_token({"sub": "x", "jellyfin_id": "someone-else"})}
    res = client.post("/api/v1/watch/progress", json={"token": data["token"], "position": 5}, headers=other)
    assert res.status_code == 403
    assert client.post("/api/v1/watch/progress", json={"token": data["token"], "position": 700, "event": "stop"}, headers=headers).json()["ok"]
    assert data["token"] not in watch._SESSIONS


def test_item_ids_are_validated(monkeypatch):
    client, headers, _ = _client(monkeypatch, direct=True)
    assert client.get("/api/v1/watch/items/..%2F..%2Fetc", headers=headers).status_code in (400, 404)
    assert client.get("/api/v1/watch/items/bad id!", headers=headers).status_code == 400


def test_frontend_wires_the_player():
    root = Path(__file__).resolve().parents[2] / "frontend"
    html = (root / "index.html").read_text()
    assert 'id="pmPlayer"' in html and "/js/views/watch.js?v=" in html and "/css/watch.css?v=" in html
    assert (root / "vendor" / "hls-1.5.17.min.js").is_file()


def test_library_file_maps_jellyfin_paths_into_pimedia_roots(tmp_path):
    movies, tv, media = tmp_path / "Movies", tmp_path / "TV", tmp_path
    (movies / "Heat (1995)").mkdir(parents=True)
    (movies / "Heat (1995)" / "Heat.mkv").write_bytes(b"x")
    (tv / "Show" / "Season 01").mkdir(parents=True)
    (tv / "Show" / "Season 01" / "Show S01E01.mkv").write_bytes(b"x")
    roots = {"media": media, "movies": movies, "tv": tv}

    root, rel, target = watch._library_file("/media/Movies/Heat (1995)/Heat.mkv", roots)
    assert (root, rel) == ("movies", "Heat (1995)/Heat.mkv") and target.is_file()
    assert watch._library_file("/data/tv/Show/Season 01/Show S01E01.mkv", roots)[:2] == ("tv", "Show/Season 01/Show S01E01.mkv")
    assert watch._library_file("/media/Movies/Missing/Missing.mkv", roots) is None
    assert watch._library_file("/media/../../etc/passwd", {"movies": movies}) is None


def test_trickplay_picks_sheet_closest_to_320():
    row = {"Trickplay": {"source01": {
        "160": {"Width": 160, "Height": 90, "TileWidth": 10, "TileHeight": 10, "ThumbnailCount": 300, "Interval": 10000},
        "320": {"Width": 320, "Height": 180, "TileWidth": 10, "TileHeight": 10, "ThumbnailCount": 300, "Interval": 10000},
    }}}
    t = watch._trickplay(row, "source01")
    assert t == {"width": 320, "height": 180, "cols": 10, "rows": 10, "count": 300, "interval": 10.0}
    assert watch._trickplay({}, "source01") is None


def test_play_returns_trickplay_and_tiles_are_proxied(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, calls = _client(monkeypatch, direct=True)
    original = jf._get

    async def with_trickplay(path, **params):
        row = await original(path, **params)
        if path.startswith("/Users/viewer-1/Items/"):
            row["Trickplay"] = {"source01": {"320": {"Width": 320, "Height": 180, "TileWidth": 10, "TileHeight": 10,
                                                     "ThumbnailCount": 50, "Interval": 10000}}}
        return row

    monkeypatch.setattr(jf, "_get", with_trickplay)
    data = client.post("/api/v1/watch/items/item0001/play", json={}, headers=headers).json()
    assert data["trickplay"]["url"] == f"/api/v1/watch/stream/{data['token']}/trickplay/{{index}}.jpg"
    assert data["can_fetch_subtitles"] is False
    assert watch._SESSIONS[data["token"]].trickplay_width == 320


def test_missing_subtitles_are_downloaded_best_match_first(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, calls = _client(monkeypatch, direct=True)
    downloaded = []
    monkeypatch.setattr(watch, "SUBTITLE_WAIT_SECONDS", 3.0)

    async def no_sleep(_):
        return None

    monkeypatch.setattr(watch.asyncio, "sleep", no_sleep)

    async def fake_get(path, **params):
        if "/RemoteSearch/Subtitles/" in path:
            assert path.endswith("/eng")
            assert params["isPerfectMatch"] == "true"
            return [{"Id": "low", "DownloadCount": 5}, {"Id": "hash", "IsHashMatch": True, "DownloadCount": 1}]
        if path.startswith("/Users/viewer-1/Items/"):
            streams = [{"Type": "Video", "Index": 0}, {"Type": "Audio", "Index": 1}]
            if downloaded:
                streams.append({"Type": "Subtitle", "Index": 2, "Codec": "srt", "Language": "eng", "IsExternal": True})
            return {"Id": "item0001", "Type": "Movie", "RunTimeTicks": 3600 * T, "MediaSources": [{"Id": "source01", "MediaStreams": streams}]}
        return {"Items": []}

    async def fake_send(method, path, params, body=None, timeout=10.0):
        if "/RemoteSearch/Subtitles/" in path:
            downloaded.append(path.rsplit("/", 1)[-1])
        return 204

    monkeypatch.setattr(jf, "_get", fake_get)
    monkeypatch.setattr(watch, "_send", fake_send)
    session = watch.StreamSession(token="tok", user="viewer-1", item_id="item0001", media_source_id="source01",
                                  play_session_id="p", kind="file", locator="x", subtitles={}, audio_index=1,
                                  runtime_seconds=3600)
    watch._store(session)
    res = client.post("/api/v1/watch/stream/tok/subtitles/fetch", json={"language": "eng"}, headers=headers)
    assert res.status_code == 200
    assert downloaded == ["hash"]
    assert [s["index"] for s in res.json()["subtitles"]] == [2]
    assert res.json()["subtitles"][0]["url"].endswith("/subs/2.vtt")


def _subtitle_fetch_setup(monkeypatch, *, send_status, appears_after_polls, hash_match=True):
    """A title without subtitles whose download Jellyfin answers with `send_status`
    (599 = no answer before our timeout) and whose track shows up after N item reads."""
    watch._SESSIONS.clear()
    client, headers, _calls = _client(monkeypatch, direct=True)
    sent, reads = [], []
    monkeypatch.setattr(watch, "SUBTITLE_WAIT_SECONDS", 0.5)

    async def no_sleep(_):
        return None

    monkeypatch.setattr(watch.asyncio, "sleep", no_sleep)

    async def fake_get(path, **params):
        if "/RemoteSearch/Subtitles/" in path:
            return [{"Id": f"919898_srt-eng-{n}", "DownloadCount": 10 - n, "IsHashMatch": hash_match} for n in range(1, 5)]
        if path.startswith("/Users/viewer-1/Items/"):
            streams = [{"Type": "Video", "Index": 0}, {"Type": "Audio", "Index": 1}]
            if sent:
                reads.append(1)
            if sent and appears_after_polls is not None and len(reads) > appears_after_polls:
                streams.insert(0, {"Type": "Subtitle", "Index": 0, "Codec": "subrip", "Language": "eng", "IsExternal": True})
            return {"Id": "item0001", "Type": "Episode", "RunTimeTicks": 3600 * T, "MediaSources": [{"Id": "source01", "MediaStreams": streams}]}
        return {"Items": []}

    async def fake_send(method, path, params, body=None, timeout=10.0):
        sent.append((path.rsplit("/", 1)[-1], timeout))
        return send_status

    monkeypatch.setattr(jf, "_get", fake_get)
    monkeypatch.setattr(watch, "_send", fake_send)
    watch._store(watch.StreamSession(token="tok", user="viewer-1", item_id="item0001", media_source_id="source01",
                                     play_session_id="p", kind="file", locator="x", subtitles={}, audio_index=1,
                                     runtime_seconds=3600))
    return client.post("/api/v1/watch/stream/tok/subtitles/fetch", json={"language": "eng"}, headers=headers), sent


def test_slow_subtitle_download_is_waited_for_not_repeated(monkeypatch):
    # Jellyfin still busy saving the file when our request gives up: the track
    # that arrives a little later is returned, and no second download is spent.
    res, sent = _subtitle_fetch_setup(monkeypatch, send_status=599, appears_after_polls=3)
    assert res.status_code == 200
    assert [s["index"] for s in res.json()["subtitles"]] == [0]
    assert [sub for sub, _ in sent] == ["919898_srt-eng-1"]
    assert sent[0][1] >= 30  # the download gets far longer than a normal Jellyfin call


def test_subtitle_download_that_never_lands_tries_one_more_match_at_most(monkeypatch):
    # 204 but no track (quota used up, bad file): one more match, never all of them.
    res, sent = _subtitle_fetch_setup(monkeypatch, send_status=204, appears_after_polls=None)
    assert res.status_code == 200
    assert res.json()["subtitles"] == []
    assert [sub for sub, _ in sent] == ["919898_srt-eng-1", "919898_srt-eng-2"]


def test_subtitle_download_timeout_without_a_track_stops_after_one(monkeypatch):
    res, sent = _subtitle_fetch_setup(monkeypatch, send_status=599, appears_after_polls=None)
    assert res.json()["subtitles"] == []
    assert len(sent) == 1


def test_subtitle_download_rejects_name_only_matches(monkeypatch):
    res, sent = _subtitle_fetch_setup(monkeypatch, send_status=204, appears_after_polls=None, hash_match=False)
    assert res.json()["subtitles"] == []
    assert sent == []


def test_next_episode_uses_episode_order_and_skips_duplicate_versions(monkeypatch):
    import asyncio

    current = {"Id": "episode-two", "SeriesId": "show", "Type": "Episode", "ParentIndexNumber": 1, "IndexNumber": 2}

    async def fake_get(*args, **kwargs):
        return {"Items": [
            {**current, "Id": "episode-four", "IndexNumber": 4},
            {**current, "Id": "episode-two-other-version"},
            {**current, "Id": "episode-three", "IndexNumber": 3},
        ]}

    monkeypatch.setattr(watch.jf, "_get", fake_get)
    assert asyncio.run(watch._next_episode("viewer", current))["id"] == "episode-three"
