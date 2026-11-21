import asyncio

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


@pytest.mark.asyncio
async def test_catalog_uses_deezer_on_apple_rate_limit_and_caches_verified_results(monkeypatch):
    calls = []
    row = {
        "id": 42, "title": "Things We Never Did", "duration": 248, "link": "https://www.deezer.com/track/42",
        "artist": {"name": "Sad Lovers & Giants"},
        "album": {"title": "Epic Garden Music", "cover_big": "https://e-cdns-images.dzcdn.net/cover.jpg"},
    }

    class Client(FakeClient):
        async def get(self, url, params):
            calls.append((url, params))
            await asyncio.sleep(0)
            req = httpx.Request("GET", url, params=params)
            if url == catalog._ITUNES_SEARCH:
                return httpx.Response(429, headers={"Retry-After": "60"}, request=req)
            return httpx.Response(200, json={"data": [row]}, request=req)

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    monkeypatch.setattr(catalog, "_blocked_until", {})
    monkeypatch.setattr(catalog, "_cache", catalog.OrderedDict())
    query = "things we never did sad lovers & giant"
    result = (await catalog.search(query))[0]
    assert (result["artist"], result["title"], result["album"]) == ("Sad Lovers & Giants", "Things We Never Did", "Epic Garden Music")
    assert result["provider"] == "deezer_catalog" and result["artworkUrl"]
    assert (await catalog.search(query))[0] == result
    assert [url for url, _ in calls].count(catalog._DEEZER_SEARCH) == 1
    await catalog.search(query + "s")
    assert [url for url, _ in calls].count(catalog._ITUNES_SEARCH) == 2


@pytest.mark.asyncio
async def test_musicbrainz_fills_a_catalog_miss_without_dropping_working_apple_artist(monkeypatch):
    from app.services.music import tagger

    class Client(FakeClient):
        async def get(self, url, params):
            if url == catalog._ITUNES_SEARCH and params["entity"] == "musicArtist":
                return FakeResponse({"results": [{"artistName": "Fixture Band"}]})
            if url == catalog._ITUNES_SEARCH:
                return FakeResponse({"results": [{"trackName": "Unrelated", "artistName": "Someone Else"}]})
            return FakeResponse({"data": []})

    async def recordings(_client, query):
        assert 'artistname:"fixture"' in query
        return [{
            "id": "fixture-recording", "title": "Fixture Song",
            "artist-credit": [{"name": "Fixture Band"}], "length": 241000,
            "releases": [{"title": "Studio Album"}],
        }]

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    monkeypatch.setattr(tagger, "_search_musicbrainz", recordings)
    results = await catalog.search("Fixture Band")
    assert results[0]["type"] == "artist" and results[0]["provider"] == "itunes_catalog"
    assert results[1]["title"] == "Fixture Song" and results[1]["provider"] == "musicbrainz_catalog"
