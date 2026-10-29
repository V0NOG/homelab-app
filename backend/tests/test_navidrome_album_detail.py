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
