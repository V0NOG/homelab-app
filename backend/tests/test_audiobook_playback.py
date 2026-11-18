from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import jwt
from app.routers import services
from app.services.media import library_scan
from app.services.books import activity, audiobook_access


def _settings(tmp_path: Path):
    audio = tmp_path / "Audiobooks"
    audio.mkdir()
    return SimpleNamespace(final_audiobooks_dir=audio, jwt_secret="audio-test-secret", jwt_expire_minutes=60, app_user_data_dir=tmp_path / "users")


def _client(monkeypatch, tmp_path: Path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(services, "get_settings", lambda: settings)
    monkeypatch.setattr(audiobook_access, "get_settings", lambda: settings)
    monkeypatch.setattr(activity, "get_settings", lambda: settings)
    app = FastAPI()
    app.include_router(services.router)
    token = jwt.create_token({"sub": "listener", "jellyfin_id": "listener-1", "role": "user"})
    return TestClient(app), settings, {"Authorization": f"Bearer {token}"}


def test_audiobook_library_groups_and_naturally_orders_tracks(tmp_path):
    root = tmp_path / "Audiobooks"
    book = root / "Dune"
    book.mkdir(parents=True)
    (book / "Chapter 10.mp3").write_bytes(b"ten")
    (book / "Chapter 2.mp3").write_bytes(b"two")
    (root / "Single.m4b").write_bytes(b"single")

    items = library_scan.audiobook_library(root)
    dune = next(item for item in items if item["name"] == "Dune")
    single = next(item for item in items if item["name"] == "Single")

    assert dune["track_count"] == 2
    assert [track["filename"] for track in dune["tracks"]] == ["Chapter 2.mp3", "Chapter 10.mp3"]
    assert dune["size"] == 6
    assert single["track_count"] == 1
    assert single["tracks"][0]["rel"] == "Single.m4b"


def test_audiobook_stream_supports_ranges_and_blocks_traversal(monkeypatch, tmp_path):
    client, settings, headers = _client(monkeypatch, tmp_path)
    book = settings.final_audiobooks_dir / "Dune"
    book.mkdir()
    (book / "Part 1.m4b").write_bytes(b"0123456789")

    hidden = client.get("/api/v1/audiobooks/library", headers=headers)
    assert hidden.json() == {"items": []}
    not_owned = client.get("/api/v1/audiobooks/stream", params={"path": "Dune/Part 1.m4b"}, headers=headers)
    assert not_owned.status_code == 404
    audiobook_access.record([book / "Part 1.m4b"], ["listener", "other-reader"])
    assert client.get("/api/v1/audiobooks/library", headers=headers).json()["items"][0]["name"] == "Dune"

    response = client.get(
        "/api/v1/audiobooks/stream",
        params={"path": "Dune/Part 1.m4b"},
        headers={**headers, "Range": "bytes=2-6"},
    )
    assert response.status_code == 206
    assert response.content == b"23456"
    assert response.headers["content-range"] == "bytes 2-6/10"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["content-type"].startswith("audio/mp4")

    denied = client.get(
        "/api/v1/audiobooks/stream",
        params={"path": "../outside.mp3"},
        headers=headers,
    )
    assert denied.status_code == 400


def test_books_desktop_mock_and_audiobook_player_are_wired():
    root = Path(__file__).resolve().parents[2]
    html = (root / "frontend/index.html").read_text()
    js = (root / "frontend/js/views/books.js").read_text()
    api = (root / "frontend/js/api.js").read_text()

    assert 'class="booksDesktopV2"' in html
    assert 'class="pmAbHome"' in html
    assert 'class="pmAbPlayer"' in html
    app = (root / "frontend/js/app.js").read_text()
    for name in ("setRate(value)", "setSleep(mode", "addBookmark()", "audiobookProgress(book", "setAudiobookFinished(book"):
        assert name in app
    assert "openAudiobookPage(item" in js
    assert "/css/audiobooks.css" in html
    assert "playAudiobook(item" in js
    assert "hl_audiobook_progress_v1" in (root / "frontend/js/app.js").read_text()
    assert "/api/v1/audiobooks/stream" in api
    assert "seekBy(seconds)" in (root / "frontend/js/app.js").read_text()
    assert "CHAPTERS" in html
    assert "bookMetadata" in api
    assert "pimedia:books-audiobook-open" in js


def test_desktop_manga_mock_and_books_recovery_controls_exist():
    root = Path(__file__).resolve().parents[2]
    html = (root / "frontend/index.html").read_text()
    books = (root / "frontend/js/views/books.js").read_text()
    css = (root / "frontend/css/app.css").read_text()

    assert "booksAcquisitionFeedback" in html
    assert "Remove from my library" in html
    assert "bookAcquisitionState = 'needs-source'" in books
    assert ".booksCinemaPage.booksDesktopReaderOpen" in css
    assert "booksListRenameInput" in css
