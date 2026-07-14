from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import music as music_router
from app.services.music import dedup
from app.services.music import queue as music_queue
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
