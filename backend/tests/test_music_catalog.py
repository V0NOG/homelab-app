import httpx
import pytest

from app.services.music import catalog


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


class FakeClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def get(self, url, params):
        if params["entity"] == "musicArtist":
            return FakeResponse({"results": [{
                "artistId": 123,
                "artistName": "Massive Attack",
                "primaryGenreName": "Electronic",
            }]})
        return FakeResponse({"results": [{
            "trackId": 456,
            "trackName": "Teardrop",
            "artistName": "Massive Attack",
            "collectionName": "Mezzanine",
            "artworkUrl100": "https://example.test/100x100bb.jpg",
            "trackTimeMillis": 331000,
            "releaseDate": "1998-04-20T12:00:00Z",
        }]})


@pytest.mark.asyncio
async def test_catalog_search_returns_artist_and_track_metadata(monkeypatch):
    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)

    results = await catalog.search("Massive Attack", 12)

    assert results[0]["type"] == "artist"
    assert results[0]["title"] == "Massive Attack"
    assert results[0]["artworkUrl"] == "https://example.test/600x600bb.jpg"
    assert results[0]["artworkThumbUrl"] == "https://example.test/200x200bb.jpg"
    assert results[1]["type"] == "track"
    assert results[1]["title"] == "Teardrop"
    assert results[1]["artist"] == "Massive Attack"
    assert results[1]["album"] == "Mezzanine"
    assert results[1]["artworkUrl"] == "https://example.test/600x600bb.jpg"
    assert results[1]["artworkThumbUrl"] == "https://example.test/200x200bb.jpg"
    assert results[1]["duration"] == 331
