import json
import os
import stat

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.auth.jwt import create_token, verify_token
from app.routers import setup as setup_router
from app.services import setup_wizard


class FakeJellyfin:
    """Just enough of Jellyfin's startup, auth, key and library APIs."""

    def __init__(self, wizard_done=False):
        self.wizard_done = wizard_done
        self.admin = ("owner", "correct-horse") if wizard_done else None
        self.keys = []
        self.libraries = []
        self.calls = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.calls.append((request.method, path))
        if path == "/System/Info/Public":
            return httpx.Response(200, json={"ServerName": "Test", "Version": "10.11.0",
                                             "StartupWizardCompleted": self.wizard_done})
        if path.startswith("/Startup/"):
            if self.wizard_done:
                return httpx.Response(401)
            if path == "/Startup/User" and request.method == "POST":
                body = json.loads(request.content)
                self.admin = (body["Name"], body["Password"])
            if path == "/Startup/Complete":
                self.wizard_done = True
            return httpx.Response(200 if request.method == "GET" else 204, json={} if request.method == "GET" else None)
        if path == "/Users/AuthenticateByName":
            body = json.loads(request.content)
            if self.admin != (body["Username"], body["Pw"]):
                return httpx.Response(401)
            return httpx.Response(200, json={"AccessToken": "session-token",
                                             "User": {"Id": "u1", "Policy": {"IsAdministrator": True}}})
        assert request.headers.get("X-Emby-Token") == "session-token"
        if path == "/Auth/Keys" and request.method == "GET":
            return httpx.Response(200, json={"Items": [{"AppName": "PiMedia", "AccessToken": k} for k in self.keys]})
        if path == "/Auth/Keys" and request.method == "POST":
            self.keys.append("minted-api-key")
            return httpx.Response(204)
        if path == "/Library/VirtualFolders" and request.method == "GET":
            return httpx.Response(200, json=[{"Name": n} for n, _ in self.libraries])
        if path == "/Library/VirtualFolders" and request.method == "POST":
            self.libraries.append((request.url.params["name"], request.url.params["paths"]))
            return httpx.Response(204)
        return httpx.Response(404)


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "s" * 64)
    monkeypatch.delenv("JELLYFIN_URL", raising=False)
    monkeypatch.delenv("JELLYFIN_API_KEY", raising=False)
    config.get_settings.cache_clear()
    setup_router._attempts.clear()
    restarts = []
    monkeypatch.setattr(setup_router, "schedule_restart", lambda: restarts.append(1))
    app = FastAPI()
    app.include_router(setup_router.router)
    yield TestClient(app), tmp_path, restarts
    config.get_settings.cache_clear()


def _fake(monkeypatch, fake):
    real = httpx.AsyncClient

    def client(*args, **kwargs):
        kwargs.pop("trust_env", None)
        return real(*args, transport=httpx.MockTransport(fake.handler), **kwargs)

    monkeypatch.setattr(setup_wizard.httpx, "AsyncClient", client)


def _session(client, tmp_path):
    assert client.get("/api/v1/setup/status").json() == {"needs_setup": True}
    code = (tmp_path / "_system" / "setup_code").read_text().strip()
    res = client.post("/api/v1/setup/session", json={"code": code.lower().replace("-", " ")})
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['token']}"}


def test_setup_code_is_private_and_needed_for_every_step(env):
    client, tmp_path, _ = env
    assert client.get("/api/v1/setup/status").json() == {"needs_setup": True}
    path = tmp_path / "_system" / "setup_code"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert client.post("/api/v1/setup/session", json={"code": "AAAA-AAAA"}).status_code == 403
    assert client.get("/api/v1/setup/services").status_code == 401
    # An ordinary sign-in token is not a setup session…
    signin = {"Authorization": "Bearer " + create_token({"sub": "1", "role": "admin"})}
    assert client.get("/api/v1/setup/services", headers=signin).status_code == 401
    # …and a setup session is not a sign-in.
    headers = _session(client, tmp_path)
    token = headers["Authorization"].split()[1]
    assert verify_token(token) is None
    assert verify_token(token, scope="setup")["scope"] == "setup"


def test_status_never_returns_the_code(env):
    client, tmp_path, _ = env
    body = client.get("/api/v1/setup/status").text
    assert (tmp_path / "_system" / "setup_code").read_text().strip() not in body


def test_code_attempts_are_rate_limited(env):
    client, _, _ = env
    codes = [client.post("/api/v1/setup/session", json={"code": "AAAA-AAAA"}).status_code for _ in range(11)]
    assert codes[:10] == [403] * 10 and codes[10] == 429


def test_fresh_jellyfin_is_bootstrapped_and_setup_finishes(env, monkeypatch):
    client, tmp_path, restarts = env
    fake = FakeJellyfin()
    _fake(monkeypatch, fake)
    headers = _session(client, tmp_path)

    assert client.post("/api/v1/setup/finish", headers=headers).status_code == 400

    res = client.post("/api/v1/setup/jellyfin", headers=headers, json={
        "url": "http://jellyfin:8096/", "username": "owner", "password": "correct-horse"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["created_admin"] is True and "api_key" not in body
    assert fake.admin == ("owner", "correct-horse")
    assert ("Movies", "/media/Movies") in fake.libraries and len(fake.libraries) == 3
    settings = config.get_settings()
    assert settings.jellyfin_url == "http://jellyfin:8096"
    assert settings.jellyfin_api_key == "minted-api-key"

    # Running it again reuses the key and doesn't duplicate libraries.
    res = client.post("/api/v1/setup/jellyfin", headers=headers, json={
        "url": "http://jellyfin:8096", "username": "owner", "password": "correct-horse"})
    assert res.json()["created_admin"] is False
    assert fake.keys == ["minted-api-key"] and len(fake.libraries) == 3

    assert client.post("/api/v1/setup/finish", headers=headers).json()["restarting"] is True
    assert restarts == [1]
    assert not (tmp_path / "_system" / "setup_code").exists()
    assert client.get("/api/v1/setup/status").json() == {"needs_setup": False}
    assert client.get("/api/v1/setup/services", headers=headers).status_code == 409
    assert client.post("/api/v1/setup/session", json={"code": "AAAA-AAAA"}).status_code == 409


def test_existing_jellyfin_needs_its_admin_password(env, monkeypatch):
    client, tmp_path, _ = env
    _fake(monkeypatch, FakeJellyfin(wizard_done=True))
    headers = _session(client, tmp_path)
    res = client.post("/api/v1/setup/jellyfin", headers=headers, json={
        "url": "http://jf:8096", "username": "owner", "password": "wrong-password"})
    assert res.status_code == 400
    assert "didn't accept" in res.json()["detail"]
    assert config.get_settings().jellyfin_api_key == ""


def test_installer_pending_marker_runs_wizard_even_with_jellyfin_url(env, monkeypatch):
    client, tmp_path, _ = env
    monkeypatch.setenv("JELLYFIN_URL", "http://jellyfin:8096")
    config.get_settings.cache_clear()
    assert client.get("/api/v1/setup/status").json() == {"needs_setup": False}
    (tmp_path / "_system").mkdir(exist_ok=True)
    (tmp_path / "_system" / "setup_pending").write_text("1\n")
    assert client.get("/api/v1/setup/status").json() == {"needs_setup": True}


def test_wizard_options_only_take_whitelisted_keys(env):
    client, tmp_path, _ = env
    headers = _session(client, tmp_path)
    assert client.put("/api/v1/setup/options", headers=headers,
                      json={"values": {"JWT_SECRET": "x"}}).status_code == 400
    assert client.put("/api/v1/setup/options", headers=headers,
                      json={"values": {"TMDB_API_KEY": "abc"}}).status_code == 200
    assert config.get_settings().tmdb_api_key == "abc"


def test_sign_in_screen_hosts_the_wizard():
    from pathlib import Path
    root = Path(__file__).resolve().parents[2] / "frontend"
    html = (root / "index.html").read_text()
    js = (root / "js" / "views" / "setup.js").read_text()
    assert 'x-data="setupWizard()"' in html and "/js/views/setup.js?v=" in html
    assert html.index("/js/views/setup.js") < html.index("/vendor/alpine-")
    assert 'x-show="checked && !needsSetup && !recovery"' in html
    assert 'x-show="checked && !needsSetup && recovery"' in html
    # The setup session lives only in memory, never in storage.
    assert "localStorage.setItem('hl_token'" not in js and "sessionStorage" not in js
    assert "'/js/views/setup.js'" in (root / "sw.js").read_text()


def test_setup_code_expires_after_a_day(env):
    client, tmp_path, _ = env
    client.get("/api/v1/setup/status")
    path = tmp_path / "_system" / "setup_code"
    old = path.read_text().strip()
    day_ago = path.stat().st_mtime - setup_wizard.CODE_TTL_SECONDS - 5
    os.utime(path, (day_ago, day_ago))
    assert client.post("/api/v1/setup/session", json={"code": old}).status_code == 403
    assert path.read_text().strip() != old


def test_reloaded_wizard_can_resume_after_jellyfin(env, monkeypatch):
    client, tmp_path, _ = env
    _fake(monkeypatch, FakeJellyfin())
    headers = _session(client, tmp_path)
    res = client.post("/api/v1/setup/jellyfin", headers=headers, json={
        "url": "http://jellyfin:8096", "username": "owner", "password": "correct-horse"})
    assert res.json()["bundled"] is True
    # A fresh session (as after a reload) sees what's already done, minus secrets.
    services = client.get("/api/v1/setup/services", headers=_session(client, tmp_path)).json()
    assert services["progress"]["jellyfin_done"] is True
    assert services["progress"]["username"] == "owner"
    assert services["jellyfin"]["connected"] is True and services["jellyfin"]["bundled"] is True
    assert "correct-horse" not in json.dumps(services) and "minted-api-key" not in json.dumps(services)
