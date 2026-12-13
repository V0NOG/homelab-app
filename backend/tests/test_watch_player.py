import asyncio
from base64 import b64decode
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from random import Random
from threading import Thread
from types import SimpleNamespace
from urllib.parse import urlencode

import httpx
import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient
from starlette.requests import ClientDisconnect

from app.auth import jwt
from app.routers import watch, watch_together
from app.services import watch_together as rooms
from app.services.media import jellyfin as jf
from app.services.media import subtitles

T = 10_000_000
STREAMS = [
    {"Type": "Video", "Index": 0, "Height": 1080},
    {"Type": "Audio", "Index": 1, "Language": "eng", "DisplayTitle": "English", "Channels": 6, "IsDefault": True},
    {"Type": "Audio", "Index": 2, "Language": "jpn", "DisplayTitle": "Japanese", "Channels": 2},
    {"Type": "Subtitle", "Index": 3, "Language": "eng", "DisplayTitle": "English", "Codec": "subrip"},
    {"Type": "Subtitle", "Index": 4, "Language": "eng", "DisplayTitle": "English SDH", "Codec": "pgssub"},
]


def _client(monkeypatch, *, direct: bool, item_id="item0001", library_viewers=("viewer-1",), streams=STREAMS):
    monkeypatch.setattr(watch, "_SUBTITLE_MISSES", OrderedDict())
    settings = SimpleNamespace(jwt_secret="watch-test-secret", jwt_expire_minutes=60,
                               jellyfin_url="http://jf.local:8096", jellyfin_api_key="KEY")
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(watch, "get_settings", lambda: settings)
    monkeypatch.setattr(jf, "get_settings", lambda: settings)
    calls = []

    async def fake_get(path, **params):
        calls.append(("GET", path, params))
        if path in {f"/Users/{uid}/Items/{item_id}" for uid in library_viewers}:
            return {"Id": item_id, "Type": "Episode", "Name": "Pilot", "SeriesId": "series01", "SeriesName": "Show",
                    "RunTimeTicks": 3600 * T, "UserData": {"PlaybackPositionTicks": 600 * T},
                    "MediaSources": [{"Id": "source01"}]}
        if path == f"/MediaSegments/{item_id}":
            return {"Items": [{"Type": "Intro", "StartTicks": 30 * T, "EndTicks": 90 * T}, {"Type": "Unknown", "StartTicks": 0, "EndTicks": 9 * T}]}
        return {"Items": []}

    async def fake_post(path, body=None, **params):
        calls.append(("POST", path, body))
        if path.endswith("/PlaybackInfo"):
            play_id = f"session-{len(calls)}"
            source = {"Id": "source01", "MediaStreams": streams, "DefaultAudioStreamIndex": 1}
            if direct and body.get("EnableDirectPlay"):
                source["SupportsDirectPlay"] = True
            else:
                query = urlencode({"AudioStreamIndex": body.get("AudioStreamIndex", 1), "api_key": "KEY",
                                   "PlaySessionId": play_id, "DeviceId": "homelab-local", "MaxHeight": 1080,
                                   "VideoBitrate": body["MaxStreamingBitrate"]})
                source["TranscodingUrl"] = f"/videos/{item_id}/master.m3u8?{query}"
            return 200, {"MediaSources": [source], "PlaySessionId": play_id}
        return 204, None

    monkeypatch.setattr(jf, "_get", fake_get)
    monkeypatch.setattr(watch, "_post", fake_post)

    async def fake_send(method, path, params, body=None):
        calls.append((method, path, body if body is not None else params))
        return 204

    monkeypatch.setattr(watch, "_send", fake_send)
    app = FastAPI()
    app.include_router(watch.router, prefix="/api/v1/watch")
    app.include_router(watch_together.router, prefix="/api/v1/watch-together")
    token = jwt.create_token({"sub": "viewer", "jellyfin_id": "viewer-1", "role": "user"})
    return TestClient(app), {"Authorization": f"Bearer {token}"}, calls


def test_playback_preferences_are_account_scoped_and_merge_partial_updates(monkeypatch, tmp_path):
    client, headers, calls = _client(monkeypatch, direct=True)
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    path = "/api/v1/watch/playback-preferences"
    defaults = {"timelinePreviews": False, "skipPreviews": False, "autoNextEpisode": True, "autoSkipIntro": False}
    assert client.get(path).status_code == 401
    assert client.patch(path, json={"autoSkipIntro": True}).status_code == 401
    response = client.get(path, headers=headers)
    assert response.json() == defaults
    assert response.headers["Cache-Control"] == "private, no-store"
    assert client.patch(path, headers=headers, json={"autoSkipIntro": "true"}).status_code == 422
    assert client.patch(path, headers=headers, json={"autoSkipIntro": None}).status_code == 422
    assert client.patch(path, headers=headers, json={"username": "other"}).status_code == 422

    changes = [{"autoSkipIntro": True}, {"timelinePreviews": True}, {"skipPreviews": True}, {"autoNextEpisode": False}]
    with ThreadPoolExecutor(max_workers=4) as callers:
        statuses = list(callers.map(lambda change: client.patch(path, headers=headers, json=change).status_code, changes))
    assert statuses == [200, 200, 200, 200]
    saved = {"timelinePreviews": True, "skipPreviews": True, "autoNextEpisode": False, "autoSkipIntro": True}
    assert client.get(path, headers=headers).json() == saved

    renamed = jwt.create_token({"sub": "renamed-viewer", "jellyfin_id": "viewer-1", "role": "user"})
    another = jwt.create_token({"sub": "viewer", "jellyfin_id": "viewer-2", "role": "user"})
    assert client.get(path, headers={"Authorization": f"Bearer {renamed}"}).json() == saved
    assert client.get(path, headers={"Authorization": f"Bearer {another}"}).json() == defaults
    assert client.patch(path, headers=headers, json={"skipPreviews": False}).json() == {**saved, "skipPreviews": False}
    assert calls == []


def test_tv_handoff_shares_fractional_resume_and_portable_tracks(monkeypatch, tmp_path):
    client, headers, calls = _client(monkeypatch, direct=True)
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    watch._SESSIONS.clear()
    history = {"PlaybackPositionTicks": 600_125_0000, "Played": False}
    jellyfin_online = True
    row = {"Id": "item0001", "Type": "Episode", "Name": "Pilot", "SeriesName": "Show", "SeriesId": "series01",
           "IndexNumber": 1, "ParentIndexNumber": 2, "RunTimeTicks": 3600 * T,
           "ProviderIds": {"Tvdb": "123"}, "MediaSources": [{"Id": "source01"}]}

    async def read(path, **params):
        if path == "/Users/viewer-1/Items/item0001":
            return {**row, "UserData": dict(history)}
        if path == "/Users/viewer-1/Items":
            return {"Items": [{"Id": "series01", "Name": "Show"}]}
        if path == "/Shows/series01/Episodes":
            return {"Items": [{**row, "UserData": dict(history)}]}
        return {}

    async def write(method, path, params, body=None, **options):
        assert (path, params) in [("/UserItems/item0001/UserData", {"userId": "viewer-1"}),
                                  ("/Users/viewer-1/Items/item0001/UserData", {})]
        if not jellyfin_online:
            return 503
        history.update(body)
        return 204

    monkeypatch.setattr(jf, "_get", read)
    monkeypatch.setattr(watch, "_send", write)
    resume_key = watch._resume_track_key("viewer-1", row["Id"])
    watch.user_preferences.update_preferences(resume_key, {
        "audio": {"choice": {"language": "jpn", "role": "main"}},
        "subtitle": {"choice": {"language": "eng", "role": "dialogue", "forced": False}},
    })
    tv_copy = {"item_id": "episode-tv01", "kind": "Episode", "title": "Pilot", "series_title": "Show",
               "season": 2, "episode": 1, "providers": {"tvdb": "123"}, "duration": 3600}
    opened = client.post("/api/v1/watch/handoff", json=tv_copy, headers=headers)
    assert opened.status_code == 200
    state = opened.json()
    assert state["position"] == 600.125
    assert state["tracks"]["audio"]["language"] == "jpn"
    assert state["tracks"]["subtitle"]["role"] == "dialogue"
    assert client.get(f"/api/v1/watch/stream/{state['token']}/file").status_code == 404
    other = {"Authorization": f"Bearer {jwt.create_token({'sub': 'other', 'jellyfin_id': 'another'})}"}
    progress = {"token": state["token"], "event": "pause", "position": 701.375, "sequence": 2,
                "tracks": {"audio": {"language": "eng", "role": "main"}, "subtitle": None}}
    assert client.post("/api/v1/watch/progress", json=progress, headers=other).status_code == 403
    assert client.post("/api/v1/watch/progress", json=progress, headers=headers).status_code == 200
    stale = {**progress, "sequence": 1, "position": 625.5, "tracks": {"audio": {"language": "jpn"}}}
    assert client.post("/api/v1/watch/progress", json=stale, headers=headers).json()["changed"] is False
    assert client.post("/api/v1/watch/handoff", json={**tv_copy, "duration": 3000}, headers=headers).status_code == 404
    final = {**progress, "event": "stop", "sequence": 3, "position": 702.625}
    jellyfin_online = False
    assert client.post("/api/v1/watch/progress", json=final, headers=headers).status_code == 502
    assert history["PlaybackPositionTicks"] == int(701.375 * T)
    jellyfin_online = True
    assert client.post("/api/v1/watch/progress", json=final, headers=headers).status_code == 200
    assert client.post("/api/v1/watch/progress", json=final, headers=headers).status_code == 404

    phone = client.post("/api/v1/watch/items/item0001/play", json={}, headers=headers).json()
    assert phone["start_seconds"] == 702.625
    assert [track["index"] for track in phone["audio"] if track["selected"]] == [1]
    assert phone["episode_subtitle_index"] == -1
    assert not any(path.startswith("/Sessions/") for _, path, _ in calls[:-1])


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


def test_history_keeps_latest_checkpoint_and_does_not_finish_a_closed_episode(monkeypatch, tmp_path):
    monkeypatch.setattr(watch, "_SESSIONS", OrderedDict())
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    client, headers, _ = _client(monkeypatch, direct=True)
    item = "item0001"
    duration = 1440
    history = {"PlaybackPositionTicks": 60 * T, "Played": False, "IsFavorite": True}
    next_up = {"Id": "item0002", "Type": "Episode", "SeriesId": "series01", "Name": "Next episode",
               "SeasonId": "season02", "RunTimeTicks": duration * T}

    async def get(path, **params):
        current = {"Id": item, "Type": "Episode", "Name": "Current episode", "SeriesId": "series01",
                   "SeasonId": "season01", "RunTimeTicks": duration * T, "UserData": dict(history)}
        if path == f"/Users/viewer-1/Items/{item}":
            return current
        if path == "/Users/viewer-1/Items/series01":
            return {"Id": "series01", "Type": "Series", "Name": "A show"}
        if path.endswith("/Items/Resume"):
            return {"Items": [current, {**next_up, "UserData": {"PlaybackPositionTicks": 100 * T}}]}
        if path == "/Shows/NextUp":
            return {"Items": [next_up]}
        if path.startswith("/MediaSegments/"):
            return {"Items": [{"Type": "Outro", "StartTicks": 1370 * T, "EndTicks": duration * T}]}
        return {"Items": []}

    async def send(method, path, params, body=None):
        if path.endswith("/UserData"):
            assert "Played" not in body
            assert params["userId"] == "viewer-1"
            history.update(body)
        if path.startswith("/UserPlayedItems/"):
            history.update(Played=(method == "POST"), PlaybackPositionTicks=0)
        return 204

    monkeypatch.setattr(watch.jf, "_get", get)
    monkeypatch.setattr(watch, "_send", send)
    play = f"/api/v1/watch/items/{item}/play"
    progress = "/api/v1/watch/progress"

    def open_video():
        return client.post(play, json={}, headers=headers).json()

    def report(token, event, position, sequence):
        response = client.post(progress, headers=headers,
                               json={"token": token, "event": event, "position": position, "sequence": sequence})
        assert response.is_success
        return response.json()

    old_tab = open_video()["token"]
    new_tab = open_video()["token"]
    assert report(new_tab, "checkpoint", 1400.25, 3)["changed"]
    assert not report(new_tab, "progress", 900, 2)["changed"]
    assert not report(old_tab, "stop", 180, 70)["changed"]
    assert report(new_tab, "stop", 1400.5, 4)["played"] is False
    assert history["IsFavorite"] and not history["Played"]
    resumed = open_video()
    assert resumed["start_seconds"] == 1400.5
    home = client.get("/api/v1/watch/home", headers=headers).json()
    assert [row["id"] for row in home["rows"][0]["items"]] == [item]
    assert [row["id"] for row in client.get("/api/v1/watch/resume", headers=headers).json()["items"]] == [item]
    show = client.get("/api/v1/watch/items/series01", headers=headers).json()
    assert show["next_up"]["id"] == item and show["season_id"] == "season01"

    assert report(resumed["token"], "advance", 1401, 1)["played"]
    assert history["Played"]
    replay = open_video()
    assert replay["start_seconds"] == 0
    assert not report(replay["token"], "pause", 200, 1)["changed"]
    assert history["Played"]
    assert client.post(f"/api/v1/watch/items/{item}/played", json={"played": False}, headers=headers).is_success
    assert not report(replay["token"], "ended", duration, 2)["changed"]
    assert not history["Played"]
    truncated = open_video()
    assert not report(truncated["token"], "ended", 65, 1)["played"]
    assert history["PlaybackPositionTicks"] == 65 * T
    short_watch = open_video()
    assert not report(short_watch["token"], "advance", 80, 1)["played"]
    rewind = open_video()
    assert rewind["start_seconds"] == 80
    assert report(rewind["token"], "stop", 0, 1)["changed"]
    assert history["PlaybackPositionTicks"] == 0


def test_series_management_checks_permissions_and_refreshes_metadata(monkeypatch):
    client, headers, _ = _client(monkeypatch, direct=True)
    allowed = False
    title = "Wrong title"
    published = []
    deleted = []
    series_id = "series01"
    prefix = f"/api/v1/watch/items/{series_id}"

    async def get(path, **params):
        if path == f"/Users/viewer-1/Items/{series_id}":
            return {"Id": series_id, "Type": "Series", "Name": title, "Path": "/media/TV/Example",
                    "ImageTags": {"Primary": "old" if title == "Wrong title" else "new"}}
        return {"Items": []}

    candidate = {"Name": "Example", "ProviderIds": {"Tmdb": "123", "Imdb": "tt7654321"}, "ProductionYear": 2022}

    async def post(path, body=None, **params):
        nonlocal title
        if path == "/Items/RemoteSearch/Series":
            assert body == {"ItemId": series_id, "SearchInfo": {"Name": "Example", "Year": 2022}}
            return 200, [candidate]
        assert path == f"/Items/RemoteSearch/Apply/{series_id}"
        assert body == candidate and params["replaceAllImages"] == "true"
        title = "Example"
        return 204, None

    async def send(method, path, params, **kwargs):
        deleted.append((method, path))
        return 204

    async def no_tmdb_results(name, *, year):
        return [], "TMDB unavailable"

    monkeypatch.setattr(watch.user_preferences, "access_for", lambda _: {"manage_series": allowed})
    monkeypatch.setattr(watch.tmdb, "search_tv", no_tmdb_results)
    monkeypatch.setattr(watch.jf, "_get", get)
    monkeypatch.setattr(watch, "_post", post)
    monkeypatch.setattr(watch, "_send", send)
    monkeypatch.setattr(watch.events, "publish", lambda kind, detail: published.append((kind, detail)))
    assert client.delete(prefix + "/series", headers=headers).status_code == 403
    allowed = True
    assert client.get(prefix, headers=headers).json()["item"]["poster"].endswith("?v=old")
    response = client.post(prefix + "/series-matches", headers=headers, json={"name": "Example", "year": "2022"})
    choice = response.json()["items"][0]["id"]
    assert client.post(prefix + "/reidentify", headers=headers, json={"choice": "fake"}).status_code == 409
    assert client.post(prefix + "/reidentify", headers=headers, json={"choice": choice}).status_code == 200
    updated = client.get(prefix, headers=headers).json()["item"]
    assert updated["title"] == "Example" and updated["poster"].endswith("?v=new")
    assert client.delete(prefix + "/series", headers=headers).status_code == 200
    assert deleted == [("DELETE", f"/Items/{series_id}")]
    assert [data["action"] for channel, data in published if channel == "watch.changed"] == ["reidentify", "delete"]


def test_series_delete_removes_folder_when_jellyfin_media_is_read_only(monkeypatch, tmp_path):
    client, headers, _ = _client(monkeypatch, direct=True)
    tv_root = tmp_path / "TV"
    series = tv_root / "Example (2022)"
    (series / "Season 01").mkdir(parents=True)
    (series / "Season 01" / "Example S01E01.mkv").write_bytes(b"video")
    keep = tv_root / "Other show"
    keep.mkdir()
    watch.get_settings().final_tv_dir = tv_root
    calls = []

    async def get(path, **params):
        return {"Id": "series01", "Type": "Series", "Name": "Example", "Path": "/media/TV/Example (2022)"}

    async def send(method, path, params, **kwargs):
        calls.append((method, path))
        # Jellyfin answers 500 "Access to the path is denied" on a read-only mount.
        return 500 if len(calls) == 1 else 204

    async def post(path, body=None, **params):
        calls.append(("POST", path, body))
        return 204, None

    monkeypatch.setattr(watch.user_preferences, "access_for", lambda _: {"manage_series": True})
    monkeypatch.setattr(watch.jf, "_get", get)
    monkeypatch.setattr(watch, "_send", send)
    monkeypatch.setattr(watch, "_post", post)
    monkeypatch.setattr(watch.events, "publish", lambda kind, detail: None)
    assert client.delete("/api/v1/watch/items/series01/series", headers=headers).status_code == 200
    assert not series.exists() and keep.is_dir()
    assert calls[1] == ("POST", "/Library/Media/Updated",
                        {"Updates": [{"Path": "/media/TV/Example (2022)", "UpdateType": "Deleted"}]})

    # A path that isn't a folder of Atrium's TV library is never touched.
    async def outside(path, **params):
        return {"Id": "series01", "Type": "Series", "Name": "Other", "Path": "/media/TV/.."}
    monkeypatch.setattr(watch.jf, "_get", outside)
    calls.clear()
    assert client.delete("/api/v1/watch/items/series01/series", headers=headers).status_code == 502
    assert keep.is_dir()


@pytest.mark.parametrize("imdb_id, external_status", [("tt1234567", "ok"), (None, "ok"), (None, "TMDB HTTP 503")])
def test_series_reidentify_prefers_tmdb_and_enriches_the_selected_show(monkeypatch, tmp_path, imdb_id, external_status):
    from xml.etree import ElementTree

    client, headers, _ = _client(monkeypatch, direct=True)
    calls = []
    applied = []
    tv_root = tmp_path / "TV"
    series = tv_root / "Wrong show"
    series.mkdir(parents=True)
    watch.get_settings().final_tv_dir = tv_root
    assert jf.write_series_nfo(series, "Wrong show", "2001", 9000)

    async def jellyfin_get(path, **params):
        return {"Id": "series01", "Type": "Series", "Name": "Wrong show", "Path": "/media/TV/Wrong show"}

    async def tmdb_get(path, params):
        calls.append((path, params))
        if path == "/search/tv":
            return {"results": [
                {"id": 82, "name": "Example Remake", "first_air_date": "2001-09-01"},
                {"id": 81, "name": "Example", "first_air_date": "2001-01-01"},
            ]}, "ok"
        assert path == "/tv/82/external_ids"
        return {"imdb_id": imdb_id}, external_status

    async def jellyfin_post(path, body=None, **params):
        assert path == "/Items/RemoteSearch/Apply/series01"
        applied.append(body)
        return 204, None

    monkeypatch.setattr(watch.user_preferences, "access_for", lambda _: {"manage_series": True})
    monkeypatch.setattr(watch.jf, "_get", jellyfin_get)
    monkeypatch.setattr(watch.tmdb, "_get", tmdb_get)
    monkeypatch.setattr(watch, "_post", jellyfin_post)
    route = "/api/v1/watch/items/series01"
    response = client.post(route + "/series-matches", headers=headers, json={"name": "Example", "year": "2001"})
    assert response.status_code == 200
    matches = response.json()["items"]
    assert [(m["name"], m["year"], m["provider"]) for m in matches] == [
        ("Example", 2001, "TheMovieDb"), ("Example Remake", 2001, "TheMovieDb")
    ]
    assert calls == [("/search/tv", {"query": "Example", "include_adult": False, "first_air_date_year": 2001})]
    response = client.post(route + "/reidentify", headers=headers, json={"choice": matches[1]["id"]})
    assert response.status_code == 200
    assert calls[-1] == ("/tv/82/external_ids", {})
    assert applied[0]["Name"] == "Example Remake"
    expected = {"Tmdb": "82"}
    if imdb_id:
        expected["Imdb"] = imdb_id
    assert applied[0]["ProviderIds"] == expected
    local_metadata = ElementTree.parse(series / "tvshow.nfo")
    assert local_metadata.findtext("title") == "Example Remake"
    assert local_metadata.findtext("uniqueid[@type='tmdb']") == "82"
    assert local_metadata.findtext("uniqueid[@type='imdb']") == imdb_id


def test_other_audio_track_is_an_hls_stream_without_secrets(monkeypatch):
    watch._SESSIONS.clear()
    client, headers, _ = _client(monkeypatch, direct=True)
    data = client.post("/api/v1/watch/items/item0001/play", json={"audio_index": 2}, headers=headers).json()
    assert data["kind"] == "hls"
    assert [a["index"] for a in data["audio"] if a["selected"]] == [2]
    session = watch._SESSIONS[data["token"]]
    assert "api_key" not in session.locator and "AudioStreamIndex=2" in session.locator


def test_next_episode_matches_tracks_by_identity_instead_of_old_indexes(monkeypatch, tmp_path):
    monkeypatch.setattr(watch, "_SESSIONS", OrderedDict())
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    client, headers, calls = _client(monkeypatch, direct=False)
    show_id = "series01"
    streams = [
        {"Type": "Audio", "Index": 1, "Language": "eng", "Channels": 2, "IsDefault": True},
        {"Type": "Audio", "Index": 2, "Language": "jpn", "Channels": 2, "Title": "Commentary"},
        {"Type": "Audio", "Index": 7, "Language": "jpn", "Channels": 6, "Codec": "eac3"},
        {"Type": "Subtitle", "Index": 3, "Language": "eng", "Codec": "subrip", "IsForced": True},
        {"Type": "Subtitle", "Index": 4, "Language": "eng", "Codec": "subrip"},
        {"Type": "Subtitle", "Index": 9, "Language": "eng", "Codec": "ass", "Title": "English SDH"},
    ]

    async def get(path, **params):
        if path.startswith(("/Users/viewer-1/Items/", "/Users/viewer-2/Items/")):
            return {"Id": path.rsplit("/", 1)[1], "Type": "Episode", "Name": "Second episode",
                    "SeriesId": show_id, "MediaSources": [{"Id": "source01"}], "RunTimeTicks": 600 * T}
        return {"Items": []}

    async def post(path, body=None, **params):
        if path.endswith("/PlaybackInfo"):
            calls.append(("POST", path, body))
            audio = body.get("AudioStreamIndex", 1)
            source = {"Id": "source01", "MediaStreams": streams, "DefaultAudioStreamIndex": 1}
            if body["EnableDirectPlay"]:
                source["SupportsDirectPlay"] = True
            else:
                source["TranscodingUrl"] = f"/Videos/item0002/master.m3u8?AudioStreamIndex={audio}&PlaySessionId=preview"
            return 200, {"MediaSources": [source], "PlaySessionId": "preview"}
        return 204, None

    monkeypatch.setattr(watch.jf, "_get", get)
    monkeypatch.setattr(watch, "_post", post)
    preferences = {
        "series_id": show_id,
        "audio": {"index": 2, "label": "Japanese", "language": "jpn", "channels": 6, "role": "main"},
        "subtitle": {"index": 3, "label": "English SDH", "language": "eng", "forced": False, "hearing_impaired": True},
    }
    url = "/api/v1/watch/items/item0002/play"
    response = client.post(url, json={"episode_tracks": preferences, "quality": "1080p"}, headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["episode_subtitle_index"] == 9
    assert next(track["index"] for track in data["audio"] if track["selected"]) == 7
    assert [row[2]["MaxStreamingBitrate"] for row in calls] == [10_000_000, 10_000_000]
    assert calls[-1][2]["AudioStreamIndex"] == 7

    response = client.post(url, json={"episode_tracks": {**preferences, "subtitle": None}}, headers=headers)
    assert response.json()["episode_subtitle_index"] == -1
    response = client.post(url, json={"episode_tracks": {**preferences, "series_id": "different"}}, headers=headers)
    assert response.json()["kind"] == "file"
    assert "episode_subtitle_index" not in response.json()
    assert next(track["index"] for track in response.json()["audio"] if track["selected"]) == 1

    # Explicit choices survive a fresh browser and even a server restart.
    explicit = client.post(url, json={"audio_index": 7, "remember_audio": True}, headers=headers).json()
    subtitle = next(track for track in explicit["subtitles"] if track["index"] == 9)
    preference_url = f"/api/v1/watch/series/{show_id}/subtitle-preference"
    assert client.post(preference_url, json={"subtitle": subtitle}, headers=headers).status_code == 200
    watch._SESSIONS.clear()
    for stream in streams:
        if stream["Index"] in {7, 9}:
            stream["Index"] += 10
    streams.append({"Type": "Subtitle", "Index": 9, "Language": "eng", "Codec": "ass", "Title": "Signs & Songs"})
    next_url = "/api/v1/watch/items/item0003/play"
    restored = client.post(next_url, json={}, headers=headers).json()
    assert restored["episode_subtitle_index"] == 19
    assert next(track["index"] for track in restored["audio"] if track["selected"]) == 17
    assert restored["episode_tracks"]["subtitle"]["title"] == "English SDH"
    assert "url" not in restored["episode_tracks"]["subtitle"]

    other_token = jwt.create_token({"sub": "someone-else", "jellyfin_id": "viewer-2"})
    other_headers = {"Authorization": f"Bearer {other_token}"}
    assert client.post(preference_url, json={"subtitle": None}, headers=other_headers).status_code == 200
    other = client.post(next_url, json={}, headers=other_headers).json()
    assert other["episode_subtitle_index"] == -1
    assert next(track["index"] for track in other["audio"] if track["selected"]) == 1
    assert client.post(next_url, json={}, headers=headers).json()["episode_subtitle_index"] == 19

    # A missing language may use native playback. Forced-only subtitles never
    # replace a previous full caption track, even if the source omits a forced flag.
    streams[:] = [stream for stream in streams if stream["Index"] in {1, 3, 9}]
    response = client.post(next_url, json={}, headers=headers)
    assert response.json()["kind"] == "file"
    assert response.json()["episode_subtitle_index"] == -1
    assert response.json()["episode_tracks"]["subtitle"]["title"] == "English SDH"


def test_resume_uses_the_viewers_last_episode_tracks_before_series_defaults(monkeypatch, tmp_path):
    monkeypatch.setattr(watch, "_SESSIONS", OrderedDict())
    monkeypatch.setattr(watch.user_preferences, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    stream_layout = [dict(track) for track in STREAMS]
    # Jellyfin exposes these two subtitles with identical metadata. Reopening
    # the same source must keep the exact track that the browser could play.
    stream_layout.append({**stream_layout[3], "Index": 7})
    client, headers, _ = _client(monkeypatch, direct=True, library_viewers=("viewer-1", "viewer-2"),
                                  streams=stream_layout)
    other_headers = {"Authorization": "Bearer " + jwt.create_token({"sub": "other", "jellyfin_id": "viewer-2"})}
    play = "/api/v1/watch/items/item0001/play"
    progress = "/api/v1/watch/progress"
    subtitle_pref = "/api/v1/watch/series/series01/subtitle-preference"

    original = client.post(play, json={"audio_index": 2}, headers=headers).json()
    checkpoint = {"token": original["token"], "event": "progress", "position": 600, "resume_subtitle_index": 7}
    assert client.post(progress, json=checkpoint, headers=other_headers).status_code == 403
    assert client.post(progress, json=checkpoint, headers=headers).status_code == 200
    # The latest browser report may come while VTT is still loading.
    assert client.post(progress, json={**checkpoint, "event": "stop", "resume_subtitle_index": None},
                       headers=headers).status_code == 200
    watch._SESSIONS.clear()
    assert client.post(subtitle_pref, json={"subtitle": None}, headers=headers).status_code == 200

    resumed = client.post(play, json={"quality": "1080p"}, headers=headers).json()
    assert resumed["start_seconds"] == 600
    assert resumed["episode_subtitle_index"] == 7
    assert [track["index"] for track in resumed["audio"] if track["selected"]] == [2]
    assert resumed["quality"] == "1080p"
    # Restarting playback and switching series defaults remain independent.
    assert resumed["episode_tracks"]["subtitle"] is None
    restarted = client.post(play, json={"start_seconds": 0}, headers=headers).json()
    assert restarted["episode_subtitle_index"] == -1
    assert restarted["start_seconds"] == 0
    assert [track["index"] for track in restarted["audio"] if track["selected"]] == [1]

    other = client.post(play, json={}, headers=other_headers).json()
    assert "episode_subtitle_index" not in other
    assert [track["index"] for track in other["audio"] if track["selected"]] == [1]

    # Replacing the file can move tracks. Match the language and track
    # metadata in that case, and keep explicit Off when that was last played.
    stream_layout.pop()
    stream_layout[2]["Index"] = 12
    stream_layout[3]["Index"] = 13
    remapped = client.post(play, json={}, headers=headers).json()
    assert remapped["episode_subtitle_index"] == 13
    assert [track["index"] for track in remapped["audio"] if track["selected"]] == [12]
    assert client.post(progress, json={**checkpoint, "token": remapped["token"], "resume_subtitle_index": -1},
                       headers=headers).status_code == 200
    subtitle = next(track for track in remapped["subtitles"] if track["index"] == 13)
    assert client.post(subtitle_pref, json={"subtitle": subtitle}, headers=headers).status_code == 200
    assert client.post(play, json={}, headers=headers).json()["episode_subtitle_index"] == -1

    # A choice made while paused survives reloading the tab before another
    # playback report arrives.
    explicit = client.post(play, json={"start_seconds": 600, "audio_index": 1, "remember_audio": True},
                           headers=headers).json()
    assert client.post(subtitle_pref, json={"subtitle": subtitle, "stream_token": explicit["token"],
                                           "subtitle_index": 13}, headers=headers).status_code == 200
    watch._SESSIONS.clear()
    assert client.post(subtitle_pref, json={"subtitle": None}, headers=headers).status_code == 200
    resumed = client.post(play, json={}, headers=headers).json()
    assert resumed["episode_subtitle_index"] == 13
    assert [track["index"] for track in resumed["audio"] if track["selected"]] == [1]


def test_watch_together_shares_a_matching_encode_until_its_last_viewer_stops(monkeypatch):
    monkeypatch.setattr(watch, "_SESSIONS", OrderedDict())
    monkeypatch.setattr(rooms, "_rooms", {})
    item = "a" * 32
    client, host, calls = _client(monkeypatch, direct=False, item_id=item,
                                  library_viewers=("viewer-1", "guest", "outsider"))

    def headers(uid):
        return {"Authorization": "Bearer " + jwt.create_token({"sub": uid, "jellyfin_id": uid, "role": "user"})}

    def play(who, **options):
        response = client.post(f"/api/v1/watch/items/{item}/play", json=options, headers=who)
        assert response.status_code == 200
        data = response.json()
        return data, watch._SESSIONS[data["token"]]

    def progress(who, data, event, **options):
        return client.post("/api/v1/watch/progress", headers=who,
                           json={"token": data["token"], "event": event, "position": 55, **options})

    guest = headers("guest")
    original, host_stream = play(host, quality="1080p")
    response = client.post("/api/v1/watch-together", headers=host,
                           json={"kind": "library", "id": item, "stream_token": original["token"]})
    assert response.status_code == 200
    room_id = response.json()["session"]["id"]
    join_url = f"/api/v1/watch-together/{room_id}/join"
    assert client.post(join_url, headers=headers("forbidden")).status_code == 403
    assert client.post(join_url, headers=guest).status_code == 200
    _, outsider = play(headers("outsider"), room_id=room_id, quality="1080p")
    joined, guest_stream = play(guest, room_id=room_id, quality="1080p")

    assert guest_stream.token != host_stream.token
    assert guest_stream.play_session_id != host_stream.play_session_id
    assert guest_stream.locator == host_stream.locator and "MaxHeight=1080" in guest_stream.locator
    assert guest_stream.encoding is host_stream.encoding
    assert outsider.encoding is not host_stream.encoding and outsider.locator != host_stream.locator
    assert progress(host, joined, "stop").status_code == 403

    async def fetch(_request, url, what, timeout=None):
        body = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nTest caption\n"
        if what == "playlist":
            body = f"#EXTM3U\n#EXTINF:6,\nclip.ts?PlaySessionId={host_stream.encoding.play_session_id}\n"
        return httpx.Response(200, text=body, request=httpx.Request("GET", url))

    segment_urls = []

    async def stream(_request, url, _headers, _content_type):
        segment_urls.append(url)
        return Response(b"1080p segment", media_type="video/mp2t")

    monkeypatch.setattr(watch, "_fetch_text", fetch)
    monkeypatch.setattr(watch, "_proxy_stream", stream)
    for data in (original, joined):
        assert client.get(data["subtitles"][0]["url"]).text.endswith("Test caption\n")
        segment_url = data["url"].replace("master.m3u8", "seg/0.ts")
        assert client.get(segment_url).content == b"1080p segment"
    assert segment_urls[0] == segment_urls[1]
    assert progress(guest, joined, "pause", subtitle_index=3).status_code == 200
    caption_report = next(payload for _, path, payload in calls if path == "/Sessions/Playing/Progress")
    assert caption_report["SubtitleStreamIndex"] == 3
    assert caption_report["PlaySessionId"] == host_stream.encoding.play_session_id

    changed, alternate = play(host, room_id=room_id, quality="1080p", audio_index=2, replace_token=original["token"])
    assert [a["index"] for a in changed["audio"] if a["selected"]] == [2]
    assert alternate.encoding is not host_stream.encoding and "AudioStreamIndex=2" in alternate.locator
    assert not [call for call in calls if call[0] == "DELETE"]
    assert client.get(joined["url"].replace("master.m3u8", "seg/0.ts")).status_code == 200
    assert client.get(changed["subtitles"][0]["url"]).text.startswith("WEBVTT")
    _, other_quality = play(guest, room_id=room_id, quality="auto")
    assert other_quality.encoding is not host_stream.encoding

    assert progress(guest, joined, "stop").status_code == 200
    deletes = [payload for method, path, payload in calls if method == "DELETE" and path == "/Videos/ActiveEncodings"]
    assert deletes == [{"DeviceId": "homelab-local", "PlaySessionId": host_stream.encoding.play_session_id}]
    stopped = [payload for _, path, payload in calls if path == "/Sessions/Playing/Stopped"]
    assert len(stopped) == 2 and all("PlaySessionId" not in payload for payload in stopped)
    assert {(payload["UserId"], payload["SubtitleStreamIndex"]) for _, path, payload in calls
            if path.endswith("/PlaybackInfo")} == {("viewer-1", -1), ("guest", -1), ("outsider", -1)}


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


def test_missing_english_subtitles_verify_episode_and_correct_a_constant_offset(monkeypatch):
    client, headers, _ = _client(monkeypatch, direct=True)
    random = Random(42)
    starts = [5 + i * 6 + random.random() * 3 for i in range(90)]

    def captions(offsets):
        def stamp(seconds):
            minutes, ms = divmod(round(seconds * 1000), 60_000)
            return f"00:{minutes:02}:{ms // 1000:02},{ms % 1000:03}"
        return "\n\n".join(f"{i+1}\n{stamp(start+offset)} --> {stamp(start+offset+1)}\nFixture"
                            for i, (start, offset) in enumerate(zip(starts, offsets)))

    candidate = captions([0] * 90)
    reference = captions([1] * 90)
    assert subtitles.matching_offset(candidate, reference, 550) == 1
    assert subtitles.matching_offset(candidate, captions([0] * 30 + [1] * 30 + [2] * 30), 550) is None
    uploaded = []
    french = {"Type":"Subtitle", "Index":2, "Language":"fra", "Codec":"ass"}
    english = {"Type":"Subtitle", "Index":3, "Language":"eng", "Codec":"srt", "IsExternal":True}
    did_search = []
    option = {"ThreeLetterISOLanguageName":"eng", "Format":"srt"}

    async def fake_get(path, **params):
        if "/RemoteSearch/Subtitles/" in path:
            did_search.append(params["isPerfectMatch"])
            return [] if params["isPerfectMatch"] == "true" else [
                {**option, "Id":"wrong", "Name":"Fixture Show S02E01"},
                {**option, "Id":"right", "Name":"Fixture Show S01E01.srt"},
            ]
        path = "/media/Fixture Show S01E01.mkv"
        return {"Id":"ep000001", "Type":"Episode", "Path":path, "SeriesName":"Fixture Show",
                "ParentIndexNumber":1, "IndexNumber":1, "MediaSources":[
            {"Id":"source01", "Path":path, "MediaStreams":[french, english] if uploaded else [french]},
        ]}

    async def fake_read(_client, path):
        assert not path.endswith("/wrong")
        return candidate if path.endswith("/right") else reference

    async def fake_send(method, path, params, body=None, timeout=10.0):
        assert method == "POST" and path == "/Videos/ep000001/Subtitles"
        assert body["Language"] == "eng" and body["Format"] == "srt"
        uploaded.append(b64decode(body["Data"]).decode())
        return 204

    monkeypatch.setattr(jf, "_get", fake_get)
    monkeypatch.setattr(subtitles, "_read", fake_read)
    monkeypatch.setattr(watch, "_send", fake_send)
    session = watch.StreamSession(token="foreign", user="viewer-1", item_id="ep000001", media_source_id="source01",
                                  play_session_id="p", kind="file", locator="x", subtitles={}, audio_index=1,
                                  runtime_seconds=550, series_id="fixture-series")
    watch._store(session)
    for _ in range(2):
        response = client.post("/api/v1/watch/stream/foreign/subtitles/fetch", json={"language":"eng"}, headers=headers)
        assert response.status_code == 200
        assert [s["language"] for s in response.json()["subtitles"]] == ["fra", "eng"]
    assert did_search == ["true", "false"]
    assert uploaded == [reference]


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


def test_stream_proxy_reuses_connections_without_sharing_request_state(monkeypatch):
    requests = []
    sockets = []

    class Upstream(ThreadingHTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            sockets.append(address)
            return connection, address

    class Media(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):
            requests.append((self.path, self.headers.get("Range"), self.headers.get("Cookie")))
            fields = {}
            if self.path == "/main.m3u8":
                status, body = 200, b"#EXTM3U\n#EXTINF:3,\nsegment.ts\n#EXT-X-ENDLIST\n"
            elif self.path == "/segment.ts":
                status, body = 200, b"video segment"
            elif self.path.endswith("/Stream.vtt"):
                status, body = 200, b"WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nCaption\n"
            elif self.headers.get("Range") == "bytes=2-4":
                status, body, fields = 206, b"cde", {"Content-Range": "bytes 2-4/6"}
            else:
                status, body = 416, b""
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Set-Cookie", "upstream=private; Path=/")
            for name, value in fields.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with Upstream(("127.0.0.1", 0), Media) as upstream:
        worker = Thread(target=upstream.serve_forever, daemon=True)
        worker.start()
        try:
            base = f"http://127.0.0.1:{upstream.server_port}"
            sessions = {
                "hls": SimpleNamespace(kind="hls", variant=None, locator=base + "/main.m3u8", segments=[],
                                       item_id="item", media_source_id="source",
                                       subtitles={3: {"codec": "subrip"}}, caption_text={}),
                "file": SimpleNamespace(kind="file", locator=base + "/file"),
            }
            monkeypatch.setattr(watch, "_session", sessions.__getitem__)
            monkeypatch.setattr(jf, "_headers", lambda: {})
            monkeypatch.setattr(jf, "_base", lambda: base)
            app = FastAPI()
            app.include_router(watch.router)
            with TestClient(app) as client:
                playlist = client.get("/stream/hls/main.m3u8")
                assert playlist.status_code == 200 and "seg/0.ts" in playlist.text
                segment = client.get("/stream/hls/seg/0.ts")
                assert segment.content == b"video segment"
                assert segment.headers["content-type"] == "video/mp2t"
                part = client.get("/stream/file/file", headers={"Range": "bytes=2-4"})
                assert part.status_code == 206 and part.content == b"cde"
                assert part.headers["content-range"] == "bytes 2-4/6"
                assert part.headers["cache-control"] == "no-store"
                captions = client.get("/stream/hls/subs/3.vtt")
                assert captions.status_code == 200 and "Caption" in captions.text
                assert len(sockets) == 1  # All four valid requests shared one connection.
                bad_range = client.get("/stream/file/file", headers={"Range": "bytes=8-9"})
                assert bad_range.status_code == 416
            assert requests == [
                ("/main.m3u8", None, None), ("/segment.ts", None, None),
                ("/file", "bytes=2-4", None),
                ("/Videos/item/source/Subtitles/3/0/Stream.vtt", None, None),
                ("/file", "bytes=8-9", None),
            ]
            previous_sockets = len(sockets)
            with TestClient(app) as client:
                assert client.get("/stream/hls/seg/0.ts").status_code == 200
            assert len(sockets) == previous_sockets + 1  # A new lifespan owns its own pool.
        finally:
            upstream.shutdown()
            worker.join(timeout=5)


def test_stream_proxy_closes_upstream_when_viewer_disconnects():
    class Media(httpx.AsyncByteStream):
        closed = False

        async def __aiter__(self):
            yield bytes(64 * 1024)
            yield bytes(64 * 1024)

        async def aclose(self):
            self.closed = True

    async def run():
        media = Media()
        transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=media))
        client = httpx.AsyncClient(transport=transport)
        upstream = await client.send(client.build_request("GET", "http://jellyfin.test/segment"), stream=True)
        response = watch._WatchStreamResponse(upstream, client)

        async def send(message):
            if message["type"] == "http.response.body":
                raise OSError("Viewer disconnected during send")

        scope = {"type": "http", "asgi": {"spec_version": "2.4"}}
        with pytest.raises(ClientDisconnect):
            await response(scope, None, send)
        assert media.closed and upstream.is_closed and client.is_closed

    asyncio.run(run())
