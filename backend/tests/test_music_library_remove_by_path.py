from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.auth.jwt import create_token
from app.routers import music
from app.services.music import duplicates
from app.services.media import navidrome


def _client(monkeypatch, tmp_path):
    lib = tmp_path / "Music"
    (lib / "Artist" / "Album").mkdir(parents=True)
    (lib / "Artist" / "Album" / "01 Song.mp3").write_bytes(b"ID3")
    (tmp_path / "secret.mp3").write_bytes(b"ID3")
    monkeypatch.setenv("JWT_SECRET", "s" * 64)
    monkeypatch.setenv("FINAL_MUSIC_DIR", str(lib))
    monkeypatch.setenv("USER_MEDIA_ROOT", str(lib / "Users"))
    monkeypatch.setenv("MUSICREQ_BASE_DIR", str(tmp_path / "req"))
    monkeypatch.setenv("APP_USER_DATA_DIR", str(tmp_path / "ud"))
    config.get_settings.cache_clear()
    monkeypatch.setattr(duplicates, "_remove_cached_file_id", lambda _id: None)
    async def scan():
        return True
    monkeypatch.setattr(navidrome, "start_scan", scan)
    app = FastAPI()
    app.include_router(music.router, prefix="/api/v1/music")
    return TestClient(app), lib


def _h(role):
    return {"Authorization": "Bearer " + create_token({"sub": "u", "role": role, "jellyfin_id": "1"})}


def test_navidrome_song_is_quarantined_by_its_library_path(monkeypatch, tmp_path):
    client, lib = _client(monkeypatch, tmp_path)
    assert client.delete("/api/v1/music/library/by-path", params={"path": "Artist/Album/01 Song.mp3"},
                         headers=_h("user")).status_code == 403
    res = client.delete("/api/v1/music/library/by-path", params={"path": "/music/Artist/Album/01 Song.mp3"},
                        headers=_h("admin"))
    assert res.status_code == 200, res.text
    assert res.json()["scan_started"] is True
    assert not (lib / "Artist" / "Album" / "01 Song.mp3").exists()
    assert (tmp_path / "req" / "quarantine" / "duplicates").exists()
    config.get_settings.cache_clear()


def test_paths_outside_the_music_library_are_refused(monkeypatch, tmp_path):
    client, _ = _client(monkeypatch, tmp_path)
    for bad in ("../secret.mp3", str(tmp_path / "secret.mp3"), "Artist/Album", ""):
        res = client.delete("/api/v1/music/library/by-path", params={"path": bad}, headers=_h("admin"))
        assert res.status_code == 404, bad
    assert (tmp_path / "secret.mp3").exists()
    config.get_settings.cache_clear()
