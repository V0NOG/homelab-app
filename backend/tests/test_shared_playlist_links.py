import errno
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.routers import services
from app.services.music import personal_library


def test_public_playlist_saves_existing_audio_without_copy(tmp_path, monkeypatch):
    root = tmp_path / "PrivateMusic"
    owner = root / "owner"
    owner.mkdir(parents=True)
    track = owner / "album" / "song.flac"
    track.parent.mkdir()
    track.write_bytes(b"real audio bytes")
    outside = tmp_path / "other.flac"
    outside.write_bytes(b"unrelated")
    (owner / "escape.flac").symlink_to(outside)
    monkeypatch.setattr(personal_library, "get_settings", lambda: SimpleNamespace(
        music_private_root=root, final_music_dir=root, user_media_root=root,
        musicreq_base_dir=root))
    rows = [
        {"path": "album/song.flac", "artist": "Artist", "title": "Song"},
        {"path": "../other.flac", "artist": "Artist", "title": "Invalid"},
        {"path": "escape.flac", "artist": "Artist", "title": "Escaped"},
    ]
    result = personal_library.link_shared_tracks("owner", "viewer", rows)
    assert result == {"linked": 1, "already": 0, "unavailable": 2}
    saved = root / "viewer" / "Artist - Song.flac"
    assert saved.samefile(track)
    assert saved.stat().st_ino == track.stat().st_ino
    assert personal_library.link_shared_tracks("owner", "viewer", rows) == {
        "linked": 0, "already": 1, "unavailable": 2}


def test_shared_playlist_never_falls_back_to_copy(tmp_path, monkeypatch):
    root = tmp_path / "PrivateMusic"
    owner = root / "owner"
    owner.mkdir(parents=True)
    (owner / "song.flac").write_bytes(b"audio")
    monkeypatch.setattr(personal_library, "get_settings", lambda: SimpleNamespace(
        music_private_root=root, final_music_dir=root, user_media_root=root,
        musicreq_base_dir=root))

    def cannot_link(*_args):
        raise OSError(errno.EXDEV, "different filesystem")

    monkeypatch.setattr(personal_library.os, "link", cannot_link)
    with pytest.raises(OSError) as error:
        personal_library.link_shared_tracks("owner", "viewer", [{"path": "song.flac", "artist": "Artist", "title": "Song"}])
    assert error.value.errno == errno.EXDEV
    assert not (root / "viewer" / "Artist - Song.flac").exists()


def test_private_playlist_cannot_be_saved(monkeypatch):
    monkeypatch.setattr(services, "require_auth", lambda _req: {"jellyfin_id": "viewer"})

    async def viewer(_claims):
        return "viewer", "password"

    async def private(_playlist_id, **_kwargs):
        return {"id": "pl-1", "owner": "owner", "public": False, "tracks": []}

    monkeypatch.setattr(services.nav, "viewer_credentials", viewer)
    monkeypatch.setattr(services.nav, "playlist_detail", private)
    req = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    with pytest.raises(HTTPException) as denied:
        asyncio.run(services.navidrome_playlist_save_to_library(req, "pl-1"))
    assert denied.value.status_code == 404
