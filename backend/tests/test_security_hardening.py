"""Regression tests for the pre-release security review."""
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import config
from app.auth import jwt
from app.routers import files, manga, youtube
from app.services import net_safety


# ── outbound URL checks ──────────────────────────────────────────────────────

@pytest.mark.parametrize("url", [
    "http://127.0.0.1:9091/transmission/rpc",
    "http://localhost:8096/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://10.0.0.8/",
    "http://192.168.1.20:4533/",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.101.102.103/",  # Tailscale / CGNAT
    "http://jellyfin.local/",
    "http://internal.example/",
    "http://rebind.example/",
    "file:///etc/passwd",
    "http://exa mple.com:99999/",
])
def test_private_and_unsupported_urls_are_not_public(url):
    assert not net_safety.url_is_public(url)


def test_public_url_is_allowed():
    assert net_safety.url_is_public("https://www.youtube.com/watch?v=abcdefghijk")


# ── manga image proxy ────────────────────────────────────────────────────────

class _FakeResponse:
    def __init__(self, status_code=200, headers=None, content=b"img"):
        self.status_code = status_code
        self.headers = headers or {}
        self.content = content

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError("bad status")


def _fake_client(responses, calls):
    class FakeClient:
        def __init__(self, **kwargs):
            assert kwargs.get("follow_redirects") is False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, url, **_kwargs):
            calls.append(url)
            return responses[url]

    return FakeClient


@pytest.fixture
def manga_proxy(monkeypatch, tmp_path):
    manga._IMAGE_CACHE.clear()
    manga._IMAGE_CACHE_BYTES = 0
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(manga, "get_settings", lambda: settings)
    calls = []

    def install(responses):
        monkeypatch.setattr(manga.httpx, "AsyncClient", _fake_client(responses, calls))
        return calls

    yield install
    manga._IMAGE_CACHE.clear()
    manga._IMAGE_CACHE_BYTES = 0


@pytest.mark.asyncio
async def test_manga_proxy_rejects_svg(manga_proxy):
    url = "https://imgsrv999.com/x.svg"
    manga_proxy({url: _FakeResponse(headers={"content-type": "image/svg+xml"}, content=b"<svg onload=alert(1)>")})
    with pytest.raises(HTTPException) as exc:
        await manga.manga_image_proxy(url)
    assert exc.value.status_code == 502


@pytest.mark.asyncio
async def test_manga_proxy_does_not_follow_redirects_to_private_hosts(manga_proxy):
    url = "https://imgsrv999.com/a.jpg"
    calls = manga_proxy({url: _FakeResponse(302, {"location": "http://127.0.0.1:9091/transmission/rpc"})})
    with pytest.raises(HTTPException) as exc:
        await manga.manga_image_proxy(url)
    assert exc.value.status_code == 400
    assert calls == [url]


@pytest.mark.asyncio
async def test_manga_proxy_does_not_follow_redirects_off_the_allow_list(manga_proxy):
    url = "https://imgsrv999.com/a.jpg"
    calls = manga_proxy({url: _FakeResponse(302, {"location": "https://evil.example/a.jpg"})})
    with pytest.raises(HTTPException):
        await manga.manga_image_proxy(url)
    assert calls == [url]


@pytest.mark.asyncio
async def test_manga_proxy_follows_allowed_redirect_and_sandboxes_response(manga_proxy):
    url = "https://www.mgeko.cc/a.jpg"
    final = "https://cdn.mangageko.com/a.jpg"
    calls = manga_proxy({
        url: _FakeResponse(301, {"location": final}),
        final: _FakeResponse(headers={"content-type": "image/jpeg"}),
    })
    res = await manga.manga_image_proxy(url)
    assert calls == [url, final]
    assert res.media_type == "image/jpeg"
    assert "sandbox" in res.headers["content-security-policy"]


# ── file browser ─────────────────────────────────────────────────────────────

@pytest.fixture
def files_client(monkeypatch, tmp_path):
    media = tmp_path / "media"
    for name in ("Movies", "TV", "Music", "Audiobooks", "Books", "Users", "Downloads"):
        (media / name).mkdir(parents=True)
    (media / "Movies" / "Film.mkv").write_bytes(b"x")
    (media / "Users" / "kid").mkdir()
    (media / "Users" / "kid" / "page.html").write_text("<script>alert(1)</script>")
    env = {
        "JWT_SECRET": "x" * 64,
        "APP_USER_DATA_DIR": str(tmp_path / "data"),
        "MEDIA_ROOT_DIR": str(media),
        "FINAL_MOVIES_DIR": str(media / "Movies"),
        "FINAL_TV_DIR": str(media / "TV"),
        "FINAL_MUSIC_DIR": str(media / "Music"),
        "FINAL_AUDIOBOOKS_DIR": str(media / "Audiobooks"),
        "FINAL_BOOKS_DIR": str(media / "Books"),
        "USER_MEDIA_ROOT": str(media / "Users"),
        "STAGING_BASE_DIR": str(media / "Downloads"),
        "MIN_FREE_GB": "0",
    }
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    config.get_settings.cache_clear()
    from app.main import create_app
    app = create_app()
    yield TestClient(app), media
    config.get_settings.cache_clear()


def _auth(role="user", sub="kid"):
    token = jwt.create_token({"sub": sub, "jellyfin_id": "1", "role": role})
    return {"Authorization": f"Bearer {token}"}


def test_regular_user_cannot_delete_shared_library(files_client):
    client, media = files_client
    res = client.request("DELETE", "/api/v1/files/delete", headers=_auth(),
                         json={"root": "movies", "path": "Film.mkv"})
    assert res.status_code == 403
    res = client.request("DELETE", "/api/v1/files/delete", headers=_auth(), json={"path": "Film.mkv"})
    assert res.status_code in {400, 404}
    assert (media / "Movies" / "Film.mkv").exists()


def test_regular_user_uploads_land_in_their_own_folder(files_client):
    client, media = files_client
    res = client.post("/api/v1/files/upload", headers=_auth(), files={"file": ("song.mp3", b"abc")})
    assert res.status_code == 200
    assert (media / "Users" / "kid" / "song.mp3").exists()
    assert not (media / "Movies" / "song.mp3").exists()
    res = client.post("/api/v1/files/upload?root=movies", headers=_auth(), files={"file": ("x.mp3", b"abc")})
    assert res.status_code == 403


def test_regular_user_can_still_manage_my_files(files_client):
    client, media = files_client
    res = client.post("/api/v1/files/mkdir", headers=_auth(), json={"root": "my-files", "path": "", "name": "Mixes"})
    assert res.status_code == 200
    res = client.request("DELETE", "/api/v1/files/delete", headers=_auth(),
                         json={"root": "my-files", "path": "Mixes"})
    assert res.status_code == 200


def test_admin_cannot_delete_a_whole_root(files_client):
    client, media = files_client
    for path in (".", "./", "Film.mkv/.."):
        res = client.request("DELETE", "/api/v1/files/delete", headers=_auth("admin", "admin"),
                             json={"root": "movies", "path": path})
        assert res.status_code == 400, path
    assert (media / "Movies" / "Film.mkv").exists()


def test_open_file_never_serves_html_inline(files_client):
    client, _media = files_client
    token = files._sign_download_payload({"sub": "kid", "role": "user", "root": "my-files",
                                          "path": "page.html", "exp": 9e12})
    res = client.get(f"/api/v1/files/open-file/{token}/page.html")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/octet-stream"
    assert res.headers["content-disposition"].startswith("attachment")
    assert "sandbox" in res.headers["content-security-policy"]


# ── Settings → Environment ───────────────────────────────────────────────────

def test_binary_paths_are_locked_from_the_ui(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path))
    path = tmp_path / "_system" / "env_overrides.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"musicreq_ytdlp": "/tmp/evil", "kepubify_path": "/tmp/evil", "min_free_gb": "3"}))
    config.get_settings.cache_clear()
    try:
        settings = config.get_settings()
        assert settings.musicreq_ytdlp != "/tmp/evil"
        assert settings.kepubify_path != "/tmp/evil"
        assert settings.min_free_gb == 3
    finally:
        config.get_settings.cache_clear()
    for key in ("musicreq_ytdlp", "musicreq_beets", "music_beet_bin", "kepubify_path"):
        assert key in config.ENV_OVERRIDE_LOCKED


# ── yt-dlp downloads ─────────────────────────────────────────────────────────

def test_youtube_download_refuses_private_hosts(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    config.get_settings.cache_clear()
    app = FastAPI()
    app.include_router(youtube.router, prefix="/api/v1/youtube")
    client = TestClient(app)
    for url in ("http://127.0.0.1:9091/transmission/rpc", "http://jellyfin.local/", "http://192.168.1.2/"):
        res = client.post("/api/v1/youtube/download", headers=_auth(), json={"url": url})
        assert res.status_code == 400, url
        res = client.post("/api/v1/youtube/playlist-info", headers=_auth(), json={"url": url})
        assert res.status_code == 400, url
    config.get_settings.cache_clear()


# ── setup-only settings ──────────────────────────────────────────────────────

def _env_client(monkeypatch, tmp_path, jellyfin_url=""):
    from app.routers import admin, env_settings

    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    if jellyfin_url:
        monkeypatch.setenv("JELLYFIN_URL", jellyfin_url)
    else:
        monkeypatch.delenv("JELLYFIN_URL", raising=False)
    config.get_settings.cache_clear()

    async def fake_is_admin(jellyfin_id):
        return jellyfin_id == "1"

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    admin._mutation_hits.clear()
    app = FastAPI()
    app.include_router(env_settings.router)
    return TestClient(app)


def test_service_urls_editable_until_setup_is_finished(monkeypatch, tmp_path):
    client = _env_client(monkeypatch, tmp_path)
    admin_headers = _auth("admin", "admin")
    listed = client.get("/api/v1/admin/env", headers=admin_headers).json()
    assert listed["setup_complete"] is False
    res = client.put("/api/v1/admin/env", headers=admin_headers,
                     json={"values": {"JELLYFIN_URL": "http://jellyfin:8096"}})
    assert res.status_code == 200

    assert client.post("/api/v1/admin/env/finish-setup", headers=admin_headers).status_code == 200
    for key, value in (("JELLYFIN_URL", "http://evil.example"), ("MEDIA_ROOT_DIR", "/"),
                       ("TRANSMISSION_HOST", "evil"), ("CORS_ORIGINS", "*")):
        res = client.put("/api/v1/admin/env", headers=admin_headers, json={"values": {key: value}})
        assert res.status_code == 400, key
    # Ordinary keys stay editable, and the setup-time override still applies.
    assert client.put("/api/v1/admin/env", headers=admin_headers,
                      json={"values": {"MIN_FREE_GB": "4"}}).status_code == 200
    assert config.get_settings().jellyfin_url == "http://jellyfin:8096"
    config.get_settings.cache_clear()


def test_existing_installs_count_as_set_up(monkeypatch, tmp_path):
    client = _env_client(monkeypatch, tmp_path, jellyfin_url="http://jellyfin:8096")
    items = client.get("/api/v1/admin/env", headers=_auth("admin", "admin")).json()["items"]
    assert next(i for i in items if i["key"] == "JELLYFIN_URL")["locked"]
    assert not next(i for i in items if i["key"] == "TMDB_API_KEY")["locked"]
    config.get_settings.cache_clear()


# ── client address behind the proxy and login limits ─────────────────────────

def _request(peer, xff=""):
    from starlette.requests import Request
    headers = [(b"x-forwarded-for", xff.encode())] if xff else []
    return Request({"type": "http", "headers": headers, "client": (peer, 1234)})


def test_forwarded_for_trusted_only_from_the_proxy(monkeypatch):
    from app.services import client_ip as cip
    monkeypatch.setenv("TRUSTED_PROXIES", "172.25.0.11")
    config.get_settings.cache_clear()
    cip._cache["key"] = None
    assert cip.client_ip(_request("172.25.0.11", "6.6.6.6, 192.168.1.50")) == "192.168.1.50"
    assert cip.client_ip(_request("172.67.0.1", "192.168.1.99")) == "172.67.0.1"
    assert cip.client_ip(_request("172.25.0.11", "not-an-ip")) == "172.25.0.11"
    config.get_settings.cache_clear()
    cip._cache["key"] = None


def test_one_users_bad_logins_dont_lock_out_others(monkeypatch):
    from app.routers import auth

    async def reject(_username, _password):
        raise ValueError("Invalid username or password")

    monkeypatch.setattr(auth, "authenticate_jellyfin", reject)
    auth._login_attempts.clear()
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    client = TestClient(app)
    codes = [client.post("/api/v1/auth/login", json={"username": "ghost", "password": "x"}).status_code
             for _ in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429
    other = client.post("/api/v1/auth/login", json={"username": "mum", "password": "x"})
    assert other.status_code == 401
    auth._login_attempts.clear()


# ── session revocation ───────────────────────────────────────────────────────

def test_logout_and_user_revocation_end_sessions(monkeypatch, tmp_path):
    from app.auth import revocation
    from app.routers import auth

    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    config.get_settings.cache_clear()
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    client = TestClient(app)

    headers = _auth(sub="kid")
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 200
    assert client.post("/api/v1/auth/logout", headers=headers).status_code == 200
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 401

    other = _auth(sub="Mum")
    assert client.get("/api/v1/auth/me", headers=other).status_code == 200
    revocation.revoke_user("mum")
    assert client.get("/api/v1/auth/me", headers=other).status_code == 401
    config.get_settings.cache_clear()


# ── Transmission login ───────────────────────────────────────────────────────

def test_transmission_login_stays_out_of_argv(monkeypatch):
    from app.services.torrent import transmission

    monkeypatch.setenv("TRANSMISSION_USERNAME", "pimedia")
    monkeypatch.setenv("TRANSMISSION_PASSWORD", "s3cret")
    config.get_settings.cache_clear()
    seen = {}

    def fake_run(cmd, **kwargs):
        seen["cmd"], seen["env"] = cmd, kwargs.get("env") or {}
        return type("R", (), {"stdout": ""})()

    monkeypatch.setattr(transmission.subprocess, "run", fake_run)
    transmission._run("transmission-remote", "transmission:9091", "-t", "all", "-i")
    assert seen["cmd"][:3] == ["transmission-remote", "transmission:9091", "-ne"]
    assert "s3cret" not in " ".join(seen["cmd"])
    assert seen["env"]["TR_AUTH"] == "pimedia:s3cret"
    config.get_settings.cache_clear()


# ── shared settings are admin-only; CORS is same-origin by default ───────────

def test_manga_sources_and_library_delete_need_admin(monkeypatch):
    from app.routers import music
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    config.get_settings.cache_clear()
    app = FastAPI()
    app.include_router(manga.router, prefix="/api/v1/manga")
    app.include_router(music.router, prefix="/api/v1/music")
    client = TestClient(app)
    assert client.post("/api/v1/manga/sources", headers=_auth(), json={"sources": []}).status_code == 403
    assert client.delete("/api/v1/music/library/abc", headers=_auth()).status_code == 403
    config.get_settings.cache_clear()


def test_cors_is_same_origin_unless_configured(monkeypatch):
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    config.get_settings.cache_clear()
    from app.main import create_app
    client = TestClient(create_app())
    res = client.options("/api/v1/auth/me", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in res.headers
    config.get_settings.cache_clear()


def test_unknown_root_is_rejected_not_redirected(files_client):
    client, media = files_client
    res = client.post("/api/v1/files/upload?root=my-files", headers=_auth("admin", "admin"),
                      files={"file": ("x.mp3", b"abc")})
    assert res.status_code == 403
    assert res.json()["detail"] == "This folder is unavailable"
    assert not (media / "Movies" / "x.mp3").exists()


@pytest.mark.asyncio
async def test_health_reports_rejected_credentials_as_down(monkeypatch):
    from app.routers import services

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, url, auth=None):
            return type("R", (), {"status_code": 200 if auth == ("u", "p") else 401})()

    monkeypatch.setattr(services.httpx, "AsyncClient", FakeClient)
    assert (await services._probe("http://t/rpc"))["ok"] is False
    assert (await services._probe("http://t/rpc", auth=("u", "p")))["ok"] is True
