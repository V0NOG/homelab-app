import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.auth import jwt
from app.routers import admin, env_settings


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "x" * 64)
    monkeypatch.setenv("TMDB_API_KEY", "from-env-secret")
    monkeypatch.setenv("TRANSMISSION_HOST", "transmission")
    config.get_settings.cache_clear()
    admins = {"12345678"}

    async def fake_is_admin(jellyfin_id):
        return jellyfin_id in admins

    monkeypatch.setattr(admin, "is_jellyfin_admin", fake_is_admin)
    admin._mutation_hits.clear()
    env_settings._restart_state["pending"] = False
    app = FastAPI()
    app.include_router(env_settings.router)
    yield TestClient(app)
    config.get_settings.cache_clear()


def _auth(jellyfin_id="12345678", role="admin"):
    token = jwt.create_token({"sub": "tester", "jellyfin_id": jellyfin_id, "role": role})
    return {"Authorization": f"Bearer {token}"}


def _item(items, key):
    return next(i for i in items if i["key"] == key)


def test_requires_verified_admin(client):
    assert client.get("/api/v1/admin/env").status_code == 401
    res = client.get("/api/v1/admin/env", headers=_auth(jellyfin_id="999", role="admin"))
    assert res.status_code == 403


def test_lists_keys_with_secrets_masked(client):
    res = client.get("/api/v1/admin/env", headers=_auth())
    assert res.status_code == 200
    items = res.json()["items"]
    tmdb = _item(items, "TMDB_API_KEY")
    assert tmdb["secret"] and tmdb["set"] and tmdb["source"] == "environment"
    assert "from-env-secret" not in json.dumps(res.json())
    host = _item(items, "TRANSMISSION_HOST")
    assert host == {**host, "value": "transmission", "secret": False, "group": "Transmission"}
    assert _item(items, "JWT_SECRET")["secret"]
    assert _item(items, "APP_USER_DATA_DIR")["locked"]


def test_reveal_returns_one_secret(client):
    res = client.get("/api/v1/admin/env/TMDB_API_KEY/reveal", headers=_auth())
    assert res.json() == {"key": "TMDB_API_KEY", "value": "from-env-secret"}
    assert client.get("/api/v1/admin/env/NOPE/reveal", headers=_auth()).status_code == 404


def test_save_writes_override_that_wins_over_env(client, tmp_path):
    res = client.put("/api/v1/admin/env", headers=_auth(),
                     json={"values": {"TMDB_API_KEY": "new-key", "MIN_FREE_GB": "5"}})
    assert res.status_code == 200 and res.json()["pending_restart"]
    path = tmp_path / "_system" / "env_overrides.json"
    assert json.loads(path.read_text()) == {"min_free_gb": "5", "tmdb_api_key": "new-key"}
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    settings = config.get_settings()
    assert settings.tmdb_api_key == "new-key" and settings.min_free_gb == 5
    assert _item(res.json()["items"], "TMDB_API_KEY")["source"] == "override"

    res = client.put("/api/v1/admin/env", headers=_auth(), json={"values": {"TMDB_API_KEY": None}})
    assert res.status_code == 200
    assert config.get_settings().tmdb_api_key == "from-env-secret"


def test_rejects_invalid_unknown_and_locked(client):
    bad = client.put("/api/v1/admin/env", headers=_auth(), json={"values": {"MIN_FREE_GB": "lots"}})
    assert bad.status_code == 400 and "MIN_FREE_GB" in bad.json()["detail"]
    assert client.put("/api/v1/admin/env", headers=_auth(), json={"values": {"NOPE": "1"}}).status_code == 400
    locked = client.put("/api/v1/admin/env", headers=_auth(), json={"values": {"APP_USER_DATA_DIR": "/tmp"}})
    assert locked.status_code == 400


def test_unreadable_overrides_file_is_ignored(client, tmp_path):
    path = tmp_path / "_system" / "env_overrides.json"
    path.parent.mkdir(parents=True)
    path.write_text("{not json")
    config.get_settings.cache_clear()
    assert config.get_settings().tmdb_api_key == "from-env-secret"


def test_frontend_wires_environment_pane():
    root = Path(__file__).resolve().parents[2]
    html = (root / "frontend/index.html").read_text()
    assert "switchSection('env')" in html and 'x-data="envSettings()"' in html
    assert "/js/views/env-settings.js" in html
    assert "'/js/views/env-settings.js'" in (root / "frontend/sw.js").read_text()
