from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import jwt, kindle_store, reading_destinations as rd
from app.routers import admin, auth, books


def repo_root() -> Path:
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
    raise RuntimeError("Could not locate project root")


def _settings(tmp_path: Path):
    root = tmp_path / "userdata"
    books_dir = tmp_path / "Books"
    books_dir.mkdir()
    return SimpleNamespace(
        app_user_data_dir=root,
        jwt_secret="test-secret",
        jwt_expire_minutes=60,
        final_books_dir=books_dir,
        final_movies_dir=tmp_path / "Movies",
        final_tv_dir=tmp_path / "TV",
        final_music_dir=tmp_path / "Music",
        final_audiobooks_dir=tmp_path / "Audiobooks",
        youtube_base_dir=tmp_path / "YouTube",
        user_media_root=tmp_path / "Users",
        kindle_smtp_host="smtp.example",
        kindle_smtp_port=587,
        kindle_smtp_user="sender@example.com",
        kindle_smtp_pass="secret",
        kindle_sender_email="sender@example.com",
    )


def _token(jellyfin_id="12345678", role="user"):
    return jwt.create_token({"sub": "tester", "jellyfin_id": jellyfin_id, "role": role, "display_name": "Tester"})


def _app():
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    app.include_router(admin.router, prefix="/api/v1/admin")
    app.include_router(books.router, prefix="/api/v1/books")
    return app


def test_admin_user_routes_require_live_jellyfin_admin(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    calls = []

    async def fake_is_admin(jellyfin_id):
        calls.append(jellyfin_id)
        return False

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    res = TestClient(_app()).get("/api/v1/admin/users", headers={"Authorization": f"Bearer {_token(role='admin')}"})
    assert res.status_code == 403
    assert calls == ["12345678"]


def test_admin_can_list_users_and_tokens_are_not_returned(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)

    async def fake_is_admin(_):
        return True

    async def fake_list():
        return {"users": [{"username": "alice", "services": {"audiobookshelf": {"token": "secret-token"}}}], "capabilities": {}}

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    monkeypatch.setattr(admin.user_management, "list_users", fake_list)
    res = TestClient(_app()).get("/api/v1/admin/users", headers={"Authorization": f"Bearer {_token(role='admin')}"})
    assert res.status_code == 200
    assert "secret-token" not in res.text


def test_admin_create_reports_partial_failure(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)

    async def fake_is_admin(_):
        return True

    async def fake_create(username, password, admin=False):
        assert password == "MixedCase123"
        return {"success": False, "results": {"jellyfin": {"ok": True}, "navidrome": {"ok": False}, "audiobookshelf": {"ok": True}}}

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    monkeypatch.setattr(admin.user_management, "create_user", fake_create)
    res = TestClient(_app()).post(
        "/api/v1/admin/users",
        headers={"Authorization": f"Bearer {_token(role='admin')}"},
        json={"username": "alice", "password": "MixedCase123"},
    )
    assert res.status_code == 200
    assert res.json()["success"] is False


def test_reading_destination_migrates_existing_kindle_and_supports_kobo(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    monkeypatch.setattr(kindle_store, "get_settings", lambda: settings)
    from app.auth import ereader_credentials as _cred
    from app.services.media import kobo_delivery as _kobo
    monkeypatch.setattr(_cred, "get_settings", lambda: settings)
    monkeypatch.setattr(_kobo, "get_settings", lambda: settings)
    user_dir = settings.app_user_data_dir / "12345678"
    user_dir.mkdir(parents=True)
    (user_dir / "kindle.json").write_text('{"kindle_email":"reader@kindle.com","linked_at":12}', encoding="utf-8")

    links = kindle_store.get_links("12345678")
    assert links[0]["email"] == "reader@kindle.com"
    kobo = rd.add_destination("12345678", {
        "platform": "kobo",
        "delivery_method": "dropbox",
        "label": "Kobo Libra",
        "preferred_format": "epub",
    })
    all_dest = rd.list_destinations("12345678")
    assert {d["platform"] for d in all_dest} == {"kindle", "kobo"}
    assert kobo["delivery_method"] == "dropbox"
    # A fresh Dropbox device starts disconnected (no token stored yet).
    assert kobo["connection_state"] == "disconnected"
    assert kobo["connected"] is False
    # Legacy "direct_download" Kobo records migrate to the real Dropbox method.
    user_dir = settings.app_user_data_dir / "12345678"
    raw = (user_dir / "reading_destinations.json").read_text()
    assert "direct_download" not in raw


def test_reading_destinations_are_user_isolated_and_validate_kindle(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    rd.add_destination("12345678", {"platform": "kindle", "delivery_method": "email", "destination_address": "a@kindle.com"})
    assert rd.list_destinations("87654321") == []
    try:
        rd.add_destination("12345678", {"platform": "kindle", "delivery_method": "email", "destination_address": "bad@example.com"})
    except ValueError as e:
        assert "@kindle.com" in str(e)
    else:
        raise AssertionError("invalid kindle address accepted")


def test_kobo_manual_fallback_delivery_is_authorised(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    monkeypatch.setattr(books, "get_settings", lambda: settings)
    book = settings.final_books_dir / "Book.epub"
    book.write_text("epub", encoding="utf-8")
    # The explicit manual fallback is the only Kobo path that completes without
    # a connected provider — it is never labelled "Send to Kobo" in the UI.
    dest = rd.add_destination("12345678", {"platform": "kobo", "delivery_method": "manual", "label": "Kobo"})
    res = TestClient(_app()).post(
        "/api/v1/books/send-to-device",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Book", "destination_id": dest["id"]},
    )
    assert res.status_code == 200, res.text
    assert res.json()["delivered"][0]["platform"] == "kobo"
    assert res.json()["delivered"][0]["delivery_method"] == "manual"


def test_kobo_dropbox_default_per_platform_and_not_connected(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    k1 = rd.add_destination("u1abcdef", {"platform": "kobo", "delivery_method": "dropbox", "label": "Kobo One"})
    k2 = rd.add_destination("u1abcdef", {"platform": "kobo", "delivery_method": "dropbox", "label": "Kobo Two", "is_default": True})
    after = {d["id"]: d for d in rd.list_destinations("u1abcdef")}
    # Setting a new default unsets the previous default for that platform.
    assert after[k2["id"]]["is_default"] is True
    assert after[k1["id"]]["is_default"] is False
    # A Kindle default is independent of the Kobo default.
    ke = rd.add_destination("u1abcdef", {"platform": "kindle", "delivery_method": "email", "destination_address": "x@kindle.com"})
    assert ke["is_default"] is True
    assert rd.get_destination("u1abcdef", k2["id"])["is_default"] is True


def test_frontend_admin_reading_and_mobile_search_guards():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    api = (root / "frontend/js/api.js").read_text()
    books_js = (root / "frontend/js/views/books.js").read_text()
    audio_js = (root / "frontend/js/views/audiobooks.js").read_text()
    sw = (root / "frontend/sw.js").read_text()
    assert "x-show=\"isAdmin\"" in html
    assert "adminUsers" in api
    assert "readingDestinations" in api
    assert "destinationGroups()" in html
    assert "http://192.168" not in api and "pimedia.local" not in api and "localhost" not in api
    assert "timeoutMs: 150000" in api
    assert "Audiobook search timed out" in audio_js
    assert "pimedia-shell-v31" in sw
    assert "Kobo" in books_js
    # E-Readers replaced the old "Reading Destinations" tab.
    assert "section==='ereaders'" in html
    assert "Reading Destinations" not in html
    assert "authenticated web download" not in html.lower()
    assert "download ready" not in html.lower()
    # Kindle + Kobo setup help with official links is present.
    assert "Personal Document Settings" in html
    assert "help.kobo.com" in html
    # Kobo (Dropbox) provider endpoints are wired in the API client.
    assert "koboConnect" in api and "koboTest" in api
