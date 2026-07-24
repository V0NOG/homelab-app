import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import music as music_router
from app.services.music import dedup
from app.services.music import csv_import
from app.services.music import queue as music_queue
from app.services.music import worker as music_worker
from app.services.music.track_identity import canonicalize


@pytest.fixture
def queue_settings(tmp_path, monkeypatch):
    settings = SimpleNamespace(musicreq_base_dir=tmp_path / "musicreq")
    monkeypatch.setattr(dedup, "get_settings", lambda: settings)
    monkeypatch.setattr(music_queue, "get_settings", lambda: settings)
    music_queue.ensure_dirs()
    return settings


def test_pending_request_blocks_same_song_until_request_finishes(queue_settings):
    identity = canonicalize(artist="Massive Attack", title="Teardrop")
    request_id, request_file = music_queue.write_request_file(
        "https://www.youtube.com/watch?v=abcdefghijk",
        custom_title="Massive Attack - Teardrop",
        status_extra={"requestIdentity": identity},
    )

    duplicate = dedup.pending_duplicate_lookup(artist="massive attack", title="TEARDROP")
    assert duplicate["status"] == "exact_duplicate"
    assert duplicate["matched_request_id"] == request_id

    request_file.replace(music_queue._dirs()["done"] / request_file.name)
    assert dedup.pending_duplicate_lookup(artist="Massive Attack", title="Teardrop")["status"] == "no_match"


def test_pending_csv_reserves_every_track(queue_settings):
    request_id = "csv_pending"
    request_file = music_queue._dirs()["inbox"] / f"{request_id}.txt"
    request_file.write_text("CSV:/tmp/list.csv:Import\n", encoding="utf-8")
    music_queue.write_initial_status(
        request_id,
        "CSV:/tmp/list.csv:Import",
        extra={"pendingTracks": [
            {"artist": "Portishead", "title": "Roads"},
            {"artist": "Massive Attack", "title": "Angel"},
        ]},
    )

    duplicate = dedup.pending_duplicate_lookup(artist="Portishead", title="Roads")
    assert duplicate["status"] == "exact_duplicate"
    assert duplicate["matched_request_id"] == request_id
    assert dedup.pending_duplicate_lookup(artist="Portishead", title="Glory Box")["status"] == "no_match"


@pytest.mark.parametrize("force", [False, True])
def test_library_duplicate_cannot_be_forced(force, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", lambda **_kwargs: {
        "status": "exact_duplicate",
        "identity": canonicalize(artist="Massive Attack", title="Teardrop"),
        "matched_path": "",
        "reason": "Same canonical artist/title/version",
    })

    response = TestClient(app).post("/api/v1/music/request", json={
        "url": "https://www.youtube.com/watch?v=abcdefghijk",
        "custom_title": "Massive Attack - Teardrop",
        "artist": "Massive Attack",
        "track": "Teardrop",
        "force": force,
    })

    assert response.status_code == 409
    assert response.json()["detail"]["message"] == "This song is already in your music library"


def test_pending_duplicate_is_rejected_before_queue_write(monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", lambda **_kwargs: {
        "status": "no_match",
        "identity": canonicalize(artist="Massive Attack", title="Teardrop"),
    })
    monkeypatch.setattr(music_router.music_dedup, "pending_duplicate_lookup", lambda **_kwargs: {
        "status": "exact_duplicate",
        "matched_request_id": "queued-track",
        "matched_title": "Teardrop",
        "reason": "This song is already queued or downloading",
    })
    monkeypatch.setattr(
        music_router.mq,
        "write_request_file",
        lambda *_args, **_kwargs: pytest.fail("duplicate request reached queue write"),
    )

    response = TestClient(app).post("/api/v1/music/request", json={
        "url": "https://www.youtube.com/watch?v=abcdefghijk",
        "custom_title": "Massive Attack - Teardrop",
        "artist": "Massive Attack",
        "track": "Teardrop",
    })

    assert response.status_code == 409
    assert response.json()["detail"]["matched_request_id"] == "queued-track"


def test_csv_skips_library_and_in_file_duplicates(queue_settings, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "pending_identities", lambda: [])
    monkeypatch.setattr(
        music_router.music_dedup,
        "pending_duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )

    def library_lookup(artist="", title="", **_kwargs):
        identity = canonicalize(artist=artist, title=title)
        if title == "Teardrop":
            return {"status": "exact_duplicate", "identity": identity, "matched_path": ""}
        return {"status": "no_match", "identity": identity}

    async def search(_query, _limit):
        return [{"title": _query.replace(" explicit", "")}]

    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", library_lookup)
    monkeypatch.setattr(music_router.ytdlp, "search", search)

    response = TestClient(app).post(
        "/api/v1/music/requests/csv",
        files={"file": ("playlist.csv", b"artist,title\nPortishead,Roads\nPortishead,Roads\nMassive Attack,Teardrop\n", "text/csv")},
        data={"playlist_name": "Trip Hop"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["queued"] == 1
    assert {row["reason"] for row in payload["skipped"]} == {
        "Duplicate entry in this playlist",
        "Already in your music library",
    }
    status = music_queue.read_status(payload["request_id"])
    assert status["pendingTracks"] == [{"artist": "Portishead", "title": "Roads"}]


def test_spotify_analyzer_csv_preserves_identity_and_audio_features():
    content = (
        "\ufeff#,Song,Artist,BPM,Energy,Duration,Genres,Album,"
        "Spotify Track Id,ISRC,Dance,Acoustic,Instrumental,Valence\n"
        "1,Cold Out There,Jon Hopkins,160,9,03:54,\"idm, ambient\","
        "Opalescent,4z8MKWVvELtOmGNQuaTGQM,GBDDN9900067,39,93,92,3\n"
    ).encode("utf-8")

    tracks = csv_import.parse_tracks(content)

    assert tracks == [{
        "artist": "Jon Hopkins",
        "title": "Cold Out There",
        "album": "Opalescent",
        "duration": 234,
        "spotify_track_id": "4z8MKWVvELtOmGNQuaTGQM",
        "isrc": "GBDDN9900067",
        "genres": "idm, ambient",
        "bpm": "160",
        "energy": "9",
        "dance": "39",
        "acoustic": "93",
        "instrumental": "92",
        "valence": "3",
        "download": "1",
    }]


def test_song_column_csv_upload_queues_without_parallel_youtube_preflight(queue_settings, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "pending_identities", lambda: [])
    monkeypatch.setattr(
        music_router.music_dedup,
        "duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )
    monkeypatch.setattr(
        music_router.music_dedup,
        "pending_duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )

    async def unexpected_search(*_args, **_kwargs):
        pytest.fail("CSV upload should not perform YouTube preflight searches")

    monkeypatch.setattr(music_router.ytdlp, "search", unexpected_search)
    response = TestClient(app).post(
        "/api/v1/music/requests/csv",
        files={
            "file": (
                "spotify.csv",
                b"Song,Artist,Duration,Album,Spotify Track Id,ISRC\nCold Out There,Jon Hopkins,03:54,Opalescent,spotify-id,isrc-id\n",
                "text/csv",
            )
        },
        data={"playlist_name": "Crab"},
    )

    assert response.status_code == 200
    assert response.json()["queued"] == 1
    queued_csv = music_queue._dirs()["uploads"] / f"{response.json()['request_id']}.csv"
    parsed = csv_import.parse_tracks(queued_csv.read_bytes())
    assert parsed[0]["title"] == "Cold Out There"
    assert parsed[0]["duration"] == 234
    assert parsed[0]["spotify_track_id"] == "spotify-id"


def test_csv_source_match_ranks_official_duration_match_over_first_result(monkeypatch):
    async def search(_query, limit=8):
        assert "Jon Hopkins Cold Out There Opalescent" == _query
        assert limit == 8
        return [
            {
                "title": "Cold Out There live cover",
                "uploader": "Someone",
                "duration": 410,
                "url": "https://www.youtube.com/watch?v=wrong",
            },
            {
                "title": "Jon Hopkins - Cold Out There (Official Audio)",
                "uploader": "Jon Hopkins - Topic",
                "duration": 234,
                "url": "https://www.youtube.com/watch?v=right",
            },
        ]

    monkeypatch.setattr(music_worker.ytdlp, "search", search)
    match = asyncio.run(music_worker._csv_source_match({
        "artist": "Jon Hopkins",
        "title": "Cold Out There",
        "album": "Opalescent",
        "duration": 234,
    }))

    assert match.confidence == "high"
    assert match.result["url"].endswith("right")


def test_csv_playlist_keeps_spotify_order_when_new_track_needs_scan_retry(monkeypatch):
    from app.services.media import navidrome as nav

    searches: dict[str, int] = {}
    updates: list[list[str]] = []

    async def no_wait(_seconds):
        return None

    async def start_scan():
        return True

    async def search(query, song_count=12, user=None, password=None):
        searches[query] = searches.get(query, 0) + 1
        if query == "Artist Two Song Two" and searches[query] == 1:
            return []
        track_id = {
            "Artist One Song One": "one",
            "Artist Two Song Two": "two",
            "Artist Three Song Three": "three",
        }[query]
        title = query.rsplit(" ", 2)[-2:]
        return [{
            "id": track_id,
            "artist": query.split(" Song ", 1)[0],
            "title": " ".join(title),
            "duration": 200,
        }]

    async def create(name, user=None, password=None):
        assert name == "Ordered"
        return "playlist-id"

    async def update(playlist_id, **kwargs):
        assert playlist_id == "playlist-id"
        updates.append(kwargs["add_track_ids"])
        return True

    monkeypatch.setattr(music_worker.asyncio, "sleep", no_wait)
    monkeypatch.setattr(nav, "start_scan", start_scan)
    monkeypatch.setattr(nav, "search_tracks", search)
    monkeypatch.setattr(nav, "create_playlist", create)
    monkeypatch.setattr(nav, "update_playlist", update)
    tracks = [
        {"artist": "Artist One", "title": "Song One", "duration": 200},
        {"artist": "Artist Two", "title": "Song Two", "duration": 200},
        {"artist": "Artist Three", "title": "Song Three", "duration": 200},
    ]

    result = asyncio.run(music_worker._create_csv_playlist("Ordered", tracks, "user", "pass", scan=True))

    assert result["created"] is True
    assert result["trackCount"] == 3
    assert updates == [["one", "two", "three"]]
