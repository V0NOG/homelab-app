import asyncio
import json
from types import SimpleNamespace

from app.routers import torrents
from app.services.media import jellyfin, tmdb


def _response_json(response):
    return json.loads(response.body.decode("utf-8"))


def test_jellyfin_episode_check_uses_exact_season_and_episode(monkeypatch):
    monkeypatch.setattr(jellyfin, "get_settings", lambda: SimpleNamespace(
        jellyfin_url="http://jellyfin",
        jellyfin_api_key="secret",
    ))

    async def fake_get(path, **params):
        if path == "/Items":
            return {"Items": [{"Id": "show-1", "Name": "The Pitt"}]}
        if path == "/Shows/show-1/Episodes":
            assert params["Season"] == 2
            return {"Items": [
                {"IndexNumber": 4, "ParentIndexNumber": 2},
                {"IndexNumber": 6, "ParentIndexNumber": 2},
            ]}
        return {}

    monkeypatch.setattr(jellyfin, "_get", fake_get)

    assert asyncio.run(jellyfin.series_has_episode("The Pitt", 2, 4)) is True
    assert asyncio.run(jellyfin.series_has_episode("The Pitt", 2, 5)) is False


def test_airing_anime_reports_only_released_episodes(monkeypatch):
    async def fake_details(kind, tmdb_id):
        assert kind == "tv"
        assert tmdb_id == 101
        return {
            "number_of_seasons": 1,
            "number_of_episodes": 12,
            "status": "Returning Series",
            "in_production": True,
            "last_episode_to_air": {
                "season_number": 1,
                "episode_number": 5,
                "air_date": "2026-08-01",
            },
            "next_episode_to_air": {
                "season_number": 1,
                "episode_number": 6,
                "air_date": "2026-08-08",
            },
            "seasons": [
                {"season_number": 0, "name": "Specials", "episode_count": 2},
                {"season_number": 1, "name": "Season 1", "episode_count": 12},
            ],
        }, "ok"

    monkeypatch.setattr(tmdb, "details", fake_details)
    payload = _response_json(asyncio.run(torrents.media_details("anime", 101, None)))

    assert payload["seasonCount"] == 1
    assert payload["lastEpisodeToAir"] == {"season": 1, "episode": 5, "airDate": "2026-08-01"}
    assert payload["nextEpisodeToAir"]["episode"] == 6
    assert payload["seasons"] == [
        {
            "number": 1,
            "name": "Season 1",
            "episodeCount": 12,
            "airedEpisodeCount": 5,
            "airDate": "",
        }
    ]


def test_completed_prior_seasons_keep_their_full_episode_count(monkeypatch):
    async def fake_details(kind, tmdb_id):
        return {
            "number_of_seasons": 2,
            "status": "Returning Series",
            "last_episode_to_air": {"season_number": 2, "episode_number": 3},
            "seasons": [
                {"season_number": 1, "name": "Season 1", "episode_count": 12},
                {"season_number": 2, "name": "Season 2", "episode_count": 10},
            ],
        }, "ok"

    monkeypatch.setattr(tmdb, "details", fake_details)
    payload = _response_json(asyncio.run(torrents.media_details("anime", 202, None)))

    assert [season["airedEpisodeCount"] for season in payload["seasons"]] == [12, 3]


def test_media_details_returns_large_artwork(monkeypatch):
    async def fake_details(kind, tmdb_id):
        return {"backdrop_path": "/wide.jpg", "poster_path": "/tall.jpg", "seasons": []}, "ok"

    monkeypatch.setattr(tmdb, "details", fake_details)
    payload = _response_json(asyncio.run(torrents.media_details("movie", 7, None)))

    assert payload["backdropUrl"] == "https://image.tmdb.org/t/p/w1280/wide.jpg"
    assert payload["posterUrl"] == "https://image.tmdb.org/t/p/w780/tall.jpg"


def test_history_artwork_cleans_release_names_and_caches(monkeypatch):
    calls = []

    async def fake_search(query, limit=8):
        calls.append(query)
        return [
            {"media_type": "tv", "id": 2, "name": "Breaking Bad Recap", "first_air_date": "2009-01-01", "poster_path": "/x.jpg"},
            {"media_type": "tv", "id": 1396, "name": "Breaking Bad", "first_air_date": "2008-01-20", "poster_path": "/bb.jpg", "backdrop_path": "/bd.jpg"},
        ], "ok"

    monkeypatch.setattr(tmdb, "search_multi", fake_search)
    torrents._ARTWORK_CACHE.clear()

    class FakeRequest:
        async def json(self):
            return {"items": [
                {"key": "a", "title": "Breaking.Bad.S01.1080p.BluRay.x265-GROUP"},
                {"key": "b", "title": "Breaking Bad S02 720p"},
                {"key": "c", "title": ""},
            ]}

    data = _response_json(asyncio.run(torrents.artwork(FakeRequest(), None)))
    assert calls == ["Breaking Bad"]
    assert data["items"]["a"]["tmdbId"] == 1396
    assert data["items"]["a"]["posterUrl"].endswith("/w342/bb.jpg")
    assert data["items"]["b"]["title"] == "Breaking Bad"
    assert data["items"]["c"] == {}
