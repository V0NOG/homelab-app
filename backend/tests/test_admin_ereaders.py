from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import jwt, kindle_store, kobo_store, user_preferences
from app import main as app_main
from app.routers import admin, auth, books, files, kobo, services
from app.services.files import manager as fm
from app.services.media import kepubify, kobo_receiver


def repo_root() -> Path:
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
    raise RuntimeError("Could not locate project root")


def _settings(tmp_path: Path):
    books_dir = tmp_path / "Books"
    books_dir.mkdir(parents=True, exist_ok=True)
    return SimpleNamespace(
        app_user_data_dir=tmp_path / "userdata",
        jwt_secret="test-secret",
        jwt_expire_minutes=60,
        final_books_dir=books_dir,
        final_movies_dir=tmp_path / "Movies",
        final_tv_dir=tmp_path / "TV",
        final_music_dir=tmp_path / "Music",
        final_audiobooks_dir=tmp_path / "Audiobooks",
        staging_base_dir=tmp_path / "Downloads",
        youtube_base_dir=tmp_path / "YouTube",
        user_media_root=tmp_path / "Users",
        media_root_dir=tmp_path / "Media",
        kindle_smtp_host="smtp.example",
        kindle_smtp_port=587,
        kindle_smtp_user="sender@example.com",
        kindle_smtp_pass="secret",
        kindle_sender_email="sender@example.com",
        jellyfin_url="http://pinas:8096",
        audiobookshelf_url="http://pimedia:13378",
        kobo_transfer_ttl_seconds=1800,
        kobo_receiver_code_ttl_seconds=1800,
        kobo_friend_link_ttl_seconds=1800,
        kobo_max_transfer_bytes=10 * 1024 * 1024,
        kobo_public_base_url="",
        kobo_friend_one_download=True,
        kobo_friend_create_window_seconds=300,
        kobo_friend_create_limit=12,
        kepubify_path="",
        navidrome_url="http://pimedia:4533",
        navidrome_admin_username="",
        navidrome_admin_password="",
        navidrome_admin_api_prefix="/api",
        navidrome_admin_timeout_seconds=10.0,
        immich_url="http://pimedia:2283",
        search_jobs_dir=tmp_path / "search_jobs",
        enable_docs=False,
        cors_origins="*",
    )


def _token(jellyfin_id="12345678", role="user"):
    return jwt.create_token({"sub": "tester", "jellyfin_id": jellyfin_id, "role": role, "display_name": "Tester"})


def _app():
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    app.include_router(admin.router, prefix="/api/v1/admin")
    app.include_router(books.router, prefix="/api/v1/books")
    app.include_router(kobo.router, prefix="/api/v1/kobo")
    app.include_router(files.router, prefix="/api/v1/files")
    app.include_router(services.router)
    app.include_router(kobo.receiver_router)
    return app


def _patch_settings(monkeypatch, settings):
    from app.services.media import navidrome_admin
    from app.services.media import user_management
    for mod in (jwt, kindle_store, kobo_store, user_preferences, app_main, books, kobo, files, services, fm, kobo_receiver, kepubify, navidrome_admin, user_management):
        monkeypatch.setattr(mod, "get_settings", lambda: settings)


def _reset_kobo_memory():
    kobo_receiver._sessions.clear()
    kobo_receiver._code_index.clear()
    kobo_receiver._transfers.clear()
    kobo_receiver._friend_transfers.clear()
    kobo_receiver._pair_attempts.clear()
    kobo_receiver._friend_creates.clear()


def test_admin_user_routes_require_live_jellyfin_admin(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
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
    _patch_settings(monkeypatch, settings)

    async def fake_is_admin(_):
        return True

    async def fake_list():
        return {"users": [{"username": "alice", "services": {"audiobookshelf": {"token": "secret-token"}}}], "capabilities": {}}

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    monkeypatch.setattr(admin.user_management, "list_users", fake_list)
    res = TestClient(_app()).get("/api/v1/admin/users", headers={"Authorization": f"Bearer {_token(role='admin')}"})
    assert res.status_code == 200
    assert "secret-token" not in res.text


def test_navidrome_track_preview_streams_ranges_without_buffering(monkeypatch, tmp_path):
    _patch_settings(monkeypatch, _settings(tmp_path))
    calls = {}

    class FakeUpstream:
        status_code = 206
        headers = {
            "content-type": "audio/flac",
            "content-length": "8",
            "content-range": "bytes 0-7/100",
            "accept-ranges": "bytes",
        }

        async def aiter_bytes(self, _chunk_size):
            yield b"fast"
            yield b"play"

        async def aclose(self):
            calls["upstream_closed"] = True

    class FakeClient:
        async def aclose(self):
            calls["client_closed"] = True

    async def fake_open(track_id, *, range_header="", user=None, password=None):
        calls.update(track_id=track_id, range_header=range_header, user=user, password=password)
        return FakeClient(), FakeUpstream()

    monkeypatch.setattr(services, "_navidrome_user_password", lambda _claims: ("tester", "secret"))
    monkeypatch.setattr(services.nav, "open_track_stream", fake_open)

    response = TestClient(_app()).get(
        "/api/v1/navidrome/tracks/song-1/stream",
        headers={"Authorization": f"Bearer {_token()}", "Range": "bytes=0-7"},
    )

    assert response.status_code == 206
    assert response.content == b"fastplay"
    assert response.headers["content-type"].startswith("audio/flac")
    assert response.headers["content-range"] == "bytes 0-7/100"
    assert calls == {
        "track_id": "song-1",
        "range_header": "bytes=0-7",
        "user": "tester",
        "password": "secret",
        "upstream_closed": True,
        "client_closed": True,
    }


def test_admin_create_reports_partial_failure(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)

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


def test_admin_controls_files_media_root_visibility(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    settings.media_root_dir.mkdir(parents=True)
    for path in (settings.final_movies_dir, settings.final_tv_dir, settings.final_music_dir, settings.final_audiobooks_dir, settings.final_books_dir, settings.user_media_root):
        path.mkdir(parents=True, exist_ok=True)

    async def fake_is_admin(_):
        return True

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    client = TestClient(_app())
    user_headers = {"Authorization": f"Bearer {_token(role='user')}"}
    admin_headers = {"Authorization": f"Bearer {_token(role='admin')}"}

    roots = client.get("/api/v1/files/roots", headers=user_headers).json()["roots"]
    assert "media" not in {r["name"] for r in roots}

    res = client.post(
        "/api/v1/admin/users/tester/preferences",
        headers=admin_headers,
        json={"files_media_root_enabled": True},
    )
    assert res.status_code == 200

    roots = client.get("/api/v1/files/roots", headers=user_headers).json()["roots"]
    assert "media" in {r["name"] for r in roots}


def test_files_delete_preserves_trailing_space_paths(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    settings.staging_base_dir.mkdir(parents=True)
    target = settings.staging_base_dir / "folder with trailing space "
    target.mkdir()

    res = TestClient(_app()).request(
        "DELETE",
        "/api/v1/files/delete",
        headers={"Authorization": f"Bearer {_token(role='admin')}"},
        json={"root": "downloads", "path": target.name},
    )

    assert res.status_code == 200
    assert not target.exists()


def test_kindle_store_preserves_multiple_kindles_and_back_migrates(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    user_dir = settings.app_user_data_dir / "12345678"
    user_dir.mkdir(parents=True)
    (user_dir / "kindle.json").write_text('{"kindle_email":"first@kindle.com","linked_at":12}', encoding="utf-8")
    (user_dir / "reading_destinations.json").write_text(
        '{"destinations":[{"platform":"kindle","delivery_method":"email","destination_address":"second@kindle.com","created_at":13}]}',
        encoding="utf-8",
    )

    assert kindle_store.get_emails("12345678") == ["first@kindle.com", "second@kindle.com"]
    assert kindle_store.link("12345678", "third@kindle.com") is True
    assert kindle_store.link("12345678", "third@kindle.com") is True
    assert kindle_store.get_emails("12345678") == ["first@kindle.com", "second@kindle.com", "third@kindle.com"]
    kindle_store.unlink("12345678", "second@kindle.com")
    assert kindle_store.get_emails("12345678") == ["first@kindle.com", "third@kindle.com"]
    assert kindle_store.link("12345678", "bad@example.com") is False


def test_kindle_sends_existing_books_library_file_without_provider_search(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    book = settings.final_books_dir / "The Book.epub"
    book.write_bytes(b"epub")
    sent = []

    monkeypatch.setattr(kindle_store, "get_emails", lambda _user_id: ["reader@kindle.com"])
    monkeypatch.setattr(books.kindle_service, "is_configured", lambda: True)

    async def fake_send(email, path, title):
        sent.append((email, path, title, path.read_bytes()))

    monkeypatch.setattr(books.kindle_service, "send_book", fake_send)
    client = TestClient(_app())
    response = client.post(
        "/api/v1/books/send-to-kindle",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"library_rel": "The Book.epub", "title": "The Book"},
    )

    assert response.status_code == 200, response.text
    assert sent == [("reader@kindle.com", book, "The Book", b"epub")]


def test_kindle_oceanofpdf_send_uses_temporary_file_not_library(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    sent_paths = []

    monkeypatch.setattr(kindle_store, "get_emails", lambda _user_id: ["reader@kindle.com"])
    monkeypatch.setattr(books.kindle_service, "is_configured", lambda: True)

    async def fake_download(_url, _extension, destination, _max_bytes):
        destination.write_bytes(b"temporary-epub")
        return destination.stat().st_size, destination.name

    async def fake_send(_email, path, _title):
        assert path.exists()
        assert path.read_bytes() == b"temporary-epub"
        sent_paths.append(path)

    monkeypatch.setattr(books.oceanofpdf, "download_to", fake_download)
    monkeypatch.setattr(books.kindle_service, "send_book", fake_send)
    client = TestClient(_app())
    response = client.post(
        "/api/v1/books/send-to-kindle",
        headers={"Authorization": f"Bearer {_token()}"},
        json={
            "source": "oceanofpdf",
            "download_url": "https://oceanofpdf.com/authors/example/the-book/",
            "extension": "epub",
            "title": "The Book",
        },
    )

    assert response.status_code == 200, response.text
    assert sent_paths and not sent_paths[0].exists()
    assert list(settings.final_books_dir.iterdir()) == []


def test_books_library_match_ignores_ebook_extension(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    (settings.final_books_dir / "The Book.epub").write_bytes(b"epub")
    client = TestClient(_app())

    response = client.get(
        "/api/v1/books/library-match?title=The%20Book.epub",
        headers={"Authorization": f"Bearer {_token()}"},
    )

    assert response.status_code == 200
    assert response.json()["item"]["rel"] == "The Book.epub"


def test_books_library_match_handles_provider_heading_and_author(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    (settings.final_books_dir / "The Porpoise (Mark Haddon).epub").write_bytes(b"epub")
    (settings.final_books_dir / "The Porpoise 2.epub").write_bytes(b"sequel")
    client = TestClient(_app())

    response = client.get(
        "/api/v1/books/library-match?title=PDF%20EPUB%20The%20Porpoise%20by%20Mark%20Haddon%20Download&author=Mark%20Haddon",
        headers={"Authorization": f"Bearer {_token()}"},
    )

    assert response.status_code == 200
    assert response.json()["item"]["rel"] == "The Porpoise (Mark Haddon).epub"


def test_books_download_returns_owned_library_identity(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)

    async def fake_download(_url, _extension, destination, _max_bytes):
        destination.write_bytes(b"downloaded-epub")
        return destination.stat().st_size, destination.name

    monkeypatch.setattr(books.oceanofpdf, "download_to", fake_download)
    response = TestClient(_app()).post(
        "/api/v1/books/download",
        headers={"Authorization": f"Bearer {_token()}"},
        json={
            "source": "oceanofpdf",
            "download_url": "https://oceanofpdf.com/authors/example/the-book/",
            "extension": "epub",
            "title": "The Book",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["library_rel"] == "The Book.epub"
    assert response.json()["item"]["rel"] == "The Book.epub"


def test_kobo_receiver_pairing_multiple_devices_and_transfer(monkeypatch, tmp_path):
    _reset_kobo_memory()
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    session = kobo_receiver.create_session()
    token = kobo_receiver.claim_code(session["code"], "127.0.0.1")
    first = kobo_store.add_device("12345678", "Connor Kobo", kepubify=False)
    second = kobo_store.add_device("12345678", "Travel Kobo", kepubify=False)
    kobo_receiver.bind_session(token, "12345678", first["id"])
    assert len(kobo_store.list_devices("12345678")) == 2
    assert kobo_receiver.device_online("12345678", first["id"]) is True
    assert kobo_receiver.device_online("12345678", second["id"]) is False

    book = settings.final_books_dir / "Book.epub"
    book.write_bytes(b"epub")
    res = TestClient(_app()).post(
        "/api/v1/books/send-to-kobo",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Book", "device_ids": [first["id"]]},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["delivered"][0]["state"] == "ready"
    pending = kobo_receiver.pending_for_session(token)
    assert pending and pending[0]["filename"] == "Book.epub"
    assert "file_path" not in pending[0]


def test_kobo_cross_user_and_send_all_online_only(monkeypatch, tmp_path):
    _reset_kobo_memory()
    settings = _settings(tmp_path)
    _patch_settings(monkeypatch, settings)
    a = kobo_store.add_device("12345678", "Online Kobo")
    b = kobo_store.add_device("12345678", "Offline Kobo")
    other = kobo_store.add_device("87654321", "Other Kobo")
    kobo_receiver.ensure_session_for_device("12345678", a["id"])
    book = settings.final_books_dir / "Book.epub"
    book.write_bytes(b"epub")
    client = TestClient(_app())
    denied = client.post(
        "/api/v1/books/send-to-kobo",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Book", "device_ids": [other["id"]]},
    )
    assert denied.status_code == 400
    res = client.post(
        "/api/v1/books/send-to-kobo",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Book", "send_all": True, "online_only": True},
    )
    assert res.status_code == 200, res.text
    labels = [d["label"] for d in res.json()["delivered"]]
    assert labels == ["Online Kobo"]
    assert b["id"] not in [d["device_id"] for d in res.json()["delivered"]]


def test_kobo_public_friend_link_requires_https_and_does_not_leak_localhost(monkeypatch, tmp_path):
    _reset_kobo_memory()
    settings = _settings(tmp_path)
    settings.kobo_public_base_url = "https://kobo.example.com"
    _patch_settings(monkeypatch, settings)
    book = settings.final_books_dir / "Friend.epub"
    book.write_bytes(b"epub")
    client = TestClient(_app())
    res = client.post(
        "/api/v1/books/send-to-kobo-friend",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Friend Book"},
    )
    assert res.status_code == 200, res.text
    friend = res.json()["friend"]
    assert friend["url"].startswith("https://kobo.example.com/kobo/f/")
    assert "token" not in friend
    assert "localhost" not in res.text and "192.168." not in res.text

    status = client.get(f"/api/v1/kobo/friend/{friend['id']}", headers={"Authorization": f"Bearer {_token()}"})
    assert status.status_code == 200
    assert status.json()["state"] == "waiting"

    settings.kobo_public_base_url = "http://public.example.com"
    bad = client.post(
        "/api/v1/books/send-to-kobo-friend",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Friend Book"},
    )
    assert bad.status_code == 409


def test_kobo_public_hostname_is_route_limited(monkeypatch, tmp_path):
    _reset_kobo_memory()
    settings = _settings(tmp_path)
    settings.kobo_public_base_url = "https://kobo.example.com"
    _patch_settings(monkeypatch, settings)
    client = TestClient(app_main.create_app())

    blocked = client.get("/api/v1/auth/me", headers={"host": "kobo.example.com"})
    assert blocked.status_code == 404

    receiver = client.get("/kobo", headers={"host": "kobo.example.com"})
    assert receiver.status_code == 200
    assert "PiMedia" in receiver.text and "Kobo" in receiver.text

    local = client.get("/api/v1/kobo/status", headers={"Authorization": f"Bearer {_token()}"})
    assert local.status_code == 200
    payload = local.json()
    assert payload["public_security_mode"] == "kobo_routes_only"
    assert payload["public_allowed_paths"] == ["/kobo"]


def test_services_setup_info_exposes_helpful_non_secret_urls(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    settings.kobo_public_base_url = "https://pimedia.tailnet.ts.net"
    _patch_settings(monkeypatch, settings)
    client = TestClient(_app())

    res = client.get("/api/services/setup-info", headers={"Authorization": f"Bearer {_token()}"})
    assert res.status_code == 200
    payload = res.json()
    services_by_id = {svc["id"]: svc for svc in payload["services"]}
    assert services_by_id["jellyfin"]["port"] == 8096
    assert services_by_id["navidrome"]["port"] == 4533
    assert services_by_id["audiobookshelf"]["port"] == 13378
    assert services_by_id["immich"]["port"] == 2283
    assert "secret" not in res.text.lower()
    assert payload["kobo"]["public_url"] == "https://pimedia.tailnet.ts.net"


def test_navidrome_capabilities_switch_to_admin_api_when_configured(monkeypatch, tmp_path):
    from app.services.media import user_management
    settings = _settings(tmp_path)
    settings.navidrome_url = "http://localhost:4533"
    _patch_settings(monkeypatch, settings)
    assert user_management.capabilities()["navidrome"]["supported"] is False
    settings.navidrome_admin_username = "admin"
    settings.navidrome_admin_password = "Secret123"
    cap = user_management.capabilities()["navidrome"]
    assert cap["supported"] is True
    assert cap["create"] is True


def test_frontend_admin_ereader_and_mobile_search_guards():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    api = (root / "frontend/js/api.js").read_text()
    books_js = (root / "frontend/js/views/books.js").read_text()
    audio_js = (root / "frontend/js/views/audiobooks.js").read_text()
    services_js = (root / "frontend/js/views/services.js").read_text()
    sw = (root / "frontend/sw.js").read_text()

    assert "x-show=\"isAdmin\"" in html
    assert "adminUsers" in api
    assert "servicesSetupInfo" in api
    assert "section==='help'" in html
    assert "Setup Help" in html and "Tailscale example" in html
    assert "section==='ereaders'" in html
    assert "E-Readers" in html
    assert "Reading Destinations" not in html
    assert "Send to all Kindles" in html
    assert "kindle_email" in html and "kindle_send_all" in html
    assert "Send to E-Reader" in html
    assert "Send to all destinations" not in html
    assert "Dropbox" not in html and "DROPBOX" not in api
    assert "koboDevices" in api and "koboPair" in api and "bookSendToKobo" in api
    assert "torrentSearchJobCreate" in api and "torrentSearchJobGet" in api
    assert "Audiobook search timed out" in audio_js
    assert "torrentSearchJobCreate" in audio_js and "torrentSearchJobGet" in audio_js
    assert "addUserOpen" in services_js and "toggleAddUser" in services_js
    assert 'class="btn sm primary" @click="toggleAddUser()"' in html
    assert "pimedia-shell-v" in sw
    assert "Immich" in html
    assert "Show Media tab" in html and "Hide Media tab" in html
    assert "adminUserPreferences" in api
    assert "Create friend link" in html
    assert "KOBO_PUBLIC_BASE_URL" in html
    assert "Secure remote Kobo setup" in html
    assert "koboPublicAllowedPaths" in html
    assert "koboPreferredReceiverUrl" in html and "eReaderButtonLabel" in books_js
    assert "notifyEReadersChanged" in services_js and "pimedia:ereaders-changed" in services_js
    assert "Add PiMedia to Amazon's Approved Email List" in html
    assert "Copy diagnostics" in html
    assert "correlationId" in audio_js
    assert "http://192.168" not in api and "pimedia.local" not in api and "localhost" not in api


def test_navidrome_admin_login_sends_nd_authorization_header(monkeypatch, tmp_path):
    """Regression: Navidrome's web API auth middleware reads the JWT from
    X-ND-Authorization and overwrites Authorization. If we only send
    Authorization, every /api/user call 401s. This locks the header in."""
    import asyncio
    import httpx
    from app.services.media import navidrome_admin

    settings = _settings(tmp_path)
    settings.navidrome_url = "http://localhost:4533"
    settings.navidrome_admin_username = "von"
    settings.navidrome_admin_password = "Secret123"
    monkeypatch.setattr(navidrome_admin, "get_settings", lambda: settings)

    seen = {"create_auth": None}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/login":
            return httpx.Response(200, json={"token": "JWT123", "isAdmin": True, "name": "von"})
        if request.url.path == "/api/user" and request.method == "POST":
            nd = request.headers.get("X-ND-Authorization")
            seen["create_auth"] = nd
            if nd != "Bearer JWT123":
                # Mirror Navidrome: without the ND header the request is rejected.
                return httpx.Response(401, json={"error": "unauthorized"})
            return httpx.Response(200, json={"id": "u1", "userName": "jimd", "isAdmin": False})
        return httpx.Response(404)

    async def fake_client():
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://localhost:4533")

    monkeypatch.setattr(navidrome_admin, "_client", fake_client)

    user = asyncio.run(navidrome_admin.create_user("jimd", "Secret123", is_admin=False))
    assert seen["create_auth"] == "Bearer JWT123"
    assert user["username"] == "jimd"


def test_navidrome_admin_cannot_disable_users(monkeypatch, tmp_path):
    import asyncio
    from app.services.media import navidrome_admin
    settings = _settings(tmp_path)
    settings.navidrome_url = "http://localhost:4533"
    settings.navidrome_admin_username = "von"
    settings.navidrome_admin_password = "Secret123"
    monkeypatch.setattr(navidrome_admin, "get_settings", lambda: settings)
    # Navidrome has no disable concept — must raise NavidromeUnsupported, not pretend success.
    try:
        asyncio.run(navidrome_admin.set_enabled("u1", False))
    except navidrome_admin.NavidromeUnsupported:
        pass
    else:
        raise AssertionError("set_enabled should be unsupported on Navidrome")
    assert navidrome_admin.capabilities()["disable"] is False


def test_navidrome_admin_allows_private_ip_http_url():
    """Regression: a homelab Navidrome on a private IP over plain HTTP must be
    allowed (the old regex rejected 192.168.x.y because it anchored the prefix
    with $). Public HTTP hosts stay refused."""
    from app.services.media import navidrome_admin as na
    assert na._is_local_host("192.168.1.201") is True
    assert na._is_local_host("10.0.0.5") is True
    assert na._is_local_host("172.16.4.9") is True
    assert na._is_local_host("127.0.0.1") is True
    assert na._is_local_host("localhost") is True
    assert na._is_local_host("pimedia.local") is True
    assert na._is_local_host("navidrome") is True
    assert na._is_local_host("navidrome.example.com") is False
    assert na._is_local_host("8.8.8.8") is False
