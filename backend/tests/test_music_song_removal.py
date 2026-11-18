import json

import pytest

from app import config
from app.services.media import navidrome as nav
from app.services.media import navidrome_admin as admin
from app.services.music import duplicates
from test_music_library_remove_by_path import _client, _h


@pytest.fixture
def library(monkeypatch, tmp_path):
    monkeypatch.delenv("MUSIC_PRIVATE_ROOT", raising=False)
    client, root = _client(monkeypatch, tmp_path)
    song = {"id": "song-1", "path": "Artist/Album/01 Song.mp3"}
    async def credentials(claims):
        return "listener", "test-password"
    async def get(endpoint, params=None, **kwargs):
        assert endpoint == "/rest/getSong.view"
        assert kwargs["user"] == "listener"
        return {"status": "ok", "song": song}
    scans = []
    async def scan():
        scans.append(True)
        return True
    monkeypatch.setattr(nav, "viewer_credentials", credentials)
    monkeypatch.setattr(nav, "_get", get)
    monkeypatch.setattr(nav, "start_scan", scan)
    async def native(method, endpoint):
        return {**song, "libraryPath": "/music-private/listener" if config.get_settings().music_private_root else "/music"}
    monkeypatch.setattr(admin, "configured", lambda: True)
    monkeypatch.setattr(admin, "_request_json", native)
    yield client, root, song, scans
    config.get_settings.cache_clear()


def remove(client, role="admin"):
    return client.delete("/api/v1/music/library/navidrome/song-1", headers=_h(role))


def test_admin_removal_rescans_and_repeated_delete_is_safe(library):
    client, root, _, scans = library
    response = remove(client)
    assert response.status_code == 200, response.text
    assert response.json()["scan_started"] is True
    assert scans == [True]
    assert not (root / "Artist/Album/01 Song.mp3").exists()
    assert remove(client).status_code == 404
    assert scans == [True]


@pytest.mark.parametrize("owner,expected", [("u", 200), ("other-user", 403), ("", 403)])
def test_only_requester_can_remove_shared_song(library, tmp_path, owner, expected):
    client, root, _, scans = library
    status = tmp_path / "req/status/request.json"
    status.parent.mkdir(parents=True)
    status.write_text(json.dumps({"status": "DONE", "nav_user": owner,
                                  "imported_paths": [str(root / "Artist/Album/01 Song.mp3")]}))
    response = remove(client, "user")
    assert response.status_code == expected, response.text
    assert bool(scans) == (expected == 200)
    assert (root / "Artist/Album/01 Song.mp3").exists() == (expected != 200)


@pytest.mark.parametrize("path", ["../secret.mp3", "/etc/passwd", "Artist/Album", "", "Artist/Album/escape.mp3"])
def test_untrusted_navidrome_paths_cannot_escape(library, tmp_path, path):
    client, root, song, scans = library
    (root / "Artist/Album/escape.mp3").symlink_to(tmp_path / "secret.mp3")
    song["path"] = path
    assert remove(client).status_code == 404
    assert not scans
    assert (tmp_path / "secret.mp3").exists()


def test_failed_scan_reports_successful_removal(library, monkeypatch):
    client, root, _, _ = library
    async def scan():
        raise RuntimeError("Navidrome unavailable")
    monkeypatch.setattr(nav, "start_scan", scan)
    response = remove(client)
    assert response.status_code == 200
    assert response.json()["scan_started"] is False
    assert not (root / "Artist/Album/01 Song.mp3").exists()


def test_private_library_removal_does_not_touch_shared_or_other_user(library, monkeypatch, tmp_path):
    client, shared, song, scans = library
    private = tmp_path / "PrivateMusic"
    for user in ("listener", "other-user"):
        folder = private / user / "Artist/Album"
        folder.mkdir(parents=True)
        (folder / "01 Song.mp3").write_bytes(b"ID3")
    monkeypatch.setenv("MUSIC_PRIVATE_ROOT", str(private))
    config.get_settings.cache_clear()
    assert remove(client, "user").status_code == 200
    assert not (private / "listener" / song["path"]).exists()
    assert (private / "other-user" / song["path"]).exists()
    assert (shared / song["path"]).exists()
    assert scans == [True]


def test_missing_or_unlinked_song_is_not_deleted(library, monkeypatch):
    client, root, song, scans = library
    song["id"] = "other-song"
    assert remove(client).status_code == 404
    async def unlinked(claims):
        return "", ""
    monkeypatch.setattr(nav, "viewer_credentials", unlinked)
    assert remove(client, "user").status_code == 409
    assert client.delete("/api/v1/music/library/navidrome/song-1").status_code == 401
    assert not scans
    assert (root / "Artist/Album/01 Song.mp3").exists()


def test_virtual_subsonic_path_uses_native_file_record(library, monkeypatch):
    client, root, song, scans = library
    song["path"] = "Gorillaz/DARE/DARE (Dare refix).mp3"
    folder = root / "Users/von"
    folder.mkdir(parents=True)
    (folder / "DARE.mp3").write_bytes(b"ID3")
    async def native(method, endpoint):
        assert endpoint == "/song/song-1"
        return {"id": "song-1", "path": "Users/von/DARE.mp3", "libraryPath": "/music"}
    monkeypatch.setattr(admin, "_request_json", native)
    response = remove(client)
    assert response.status_code == 200, response.text
    assert not (folder / "DARE.mp3").exists()
    assert (root / "Artist/Album/01 Song.mp3").exists()
    assert scans == [True]
