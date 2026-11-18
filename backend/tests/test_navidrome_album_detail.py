import asyncio

import pytest

from app.services.media import navidrome as nav

ALBUM = {
    "id": "al-1", "name": "Pablo Honey", "artist": "Radiohead", "artistId": "ar-1", "year": 1993, "genre": "Rock",
    "songCount": 2, "duration": 400, "coverArt": "al-1", "starred": "2026-01-01T00:00:00Z",
    "song": [
        {"id": "tr-2", "title": "Creep", "track": 2, "discNumber": 1, "albumId": "al-1", "duration": 238},
        {"id": "tr-1", "title": "You", "track": 1, "discNumber": 1, "albumId": "al-1", "duration": 208},
    ],
}


def run(monkeypatch, response):
    async def fake_get(path, params=None, user=None, password=None, timeout=10.0):
        assert path == "/rest/getAlbum.view" and params == {"id": "al-1"}
        return response
    monkeypatch.setattr(nav, "_get", fake_get)
    return asyncio.run(nav.album_detail("al-1", user="von", password="pw"))


def test_album_detail_shape(monkeypatch):
    item = run(monkeypatch, {"status": "ok", "album": ALBUM})
    assert {k: item[k] for k in ("id", "name", "artist", "artistId", "year", "genre", "songCount", "duration", "coverArt", "starred")} == {
        "id": "al-1", "name": "Pablo Honey", "artist": "Radiohead", "artistId": "ar-1", "year": 1993, "genre": "Rock",
        "songCount": 2, "duration": 400, "coverArt": "al-1", "starred": "2026-01-01T00:00:00Z",
    }
    assert [(t["id"], t["track"], t["disc"]) for t in item["tracks"]] == [("tr-2", 2, 1), ("tr-1", 1, 1)]


def test_missing_album_and_unavailable_navidrome(monkeypatch):
    assert run(monkeypatch, {"status": "failed", "error": {"code": 70}}) is None
    with pytest.raises(nav.NavidromeUnavailable):
        run(monkeypatch, {})


@pytest.mark.asyncio
async def test_song_catalog_is_cached_per_navidrome_user(monkeypatch):
    calls = []

    async def lookup(limit, user, password):
        calls.append(user)
        return [{"id": user + "-track", "title": "Owned song"}]

    monkeypatch.setattr(nav, "_SONG_CACHE", {})
    monkeypatch.setattr(nav, "_SONG_INFLIGHT", {})
    monkeypatch.setattr(nav, "_CATALOG_DIRTY_UNTIL", 0)
    monkeypatch.setattr(nav, "_songs_from_search", lookup)
    for user in ("alice", "bob", "alice"):
        result = await nav.songs(user=user, password="test")
        assert [row["id"] for row in result["items"]] == [user + "-track"]
    assert calls == ["alice", "bob"]


@pytest.mark.asyncio
async def test_private_library_rejects_an_account_with_shared_library_access(monkeypatch):
    from app.auth import navidrome_store
    from types import SimpleNamespace
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _id: ("alice", "test"))
    monkeypatch.setattr(navidrome_store, "linked_elsewhere", lambda *args: False)
    monkeypatch.setattr(nav, "get_settings", lambda: SimpleNamespace(music_private_root="/private"))
    monkeypatch.setattr(nav, "_PERSONAL_ACCESS", {})
    folders = [{"name": "Atrium - alice"}, {"name": "Shared"}]

    async def lookup(*args, **kwargs):
        return {"status": "ok", "musicFolders": {"musicFolder": folders}}

    monkeypatch.setattr(nav, "_get", lookup)
    assert await nav.viewer_credentials({"jellyfin_id": "personal"}) == ("", "")
    folders.pop()
    assert await nav.viewer_credentials({"jellyfin_id": "personal"}) == ("alice", "test")
