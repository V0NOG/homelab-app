import asyncio

from app.routers import torrents as torrents_router
from app.services.media import tmdb


def test_browse_keeps_owned_titles_and_marks_them(monkeypatch):
    async def fake_browse(kind, sort, genre, page):
        assert (kind, sort, genre, page) == ("anime", "top", 18, 2)
        return [
            {"id": 1, "name": "Frieren", "first_air_date": "2023-09-29", "poster_path": "/f.jpg", "backdrop_path": "/fb.jpg", "vote_average": 8.9, "genre_ids": [16, 18], "media_type": "tv", "category": "anime"},
            {"id": 2, "name": "Monster", "first_air_date": "2004-04-07", "poster_path": "/m.jpg", "vote_average": 8.7, "media_type": "tv", "category": "anime"},
        ], 40, "ok"

    async def fake_genres(kind):
        return [{"id": 16, "name": "Animation"}, {"id": 18, "name": "Drama"}], "ok"

    async def fake_check(titles):
        return {t: t.startswith("Monster") for t in titles}

    torrents_router._BROWSE_CACHE.clear()
    monkeypatch.setattr(tmdb, "browse", fake_browse)
    monkeypatch.setattr(tmdb, "genres", fake_genres)
    monkeypatch.setattr(torrents_router.jellyfin, "check_titles", fake_check)
    monkeypatch.setattr(torrents_router.jellyfin, "_LIBRARY_LAST_FETCH", 10**12, raising=False)

    resp = asyncio.run(torrents_router.browse_catalogue(kind="anime", sort="top", genre=18, page=2, _=None))
    import json
    data = json.loads(resp.body)
    assert data["totalPages"] == 40 and data["page"] == 2
    assert [g["name"] for g in data["genres"]] == ["Drama"]  # Animation is implied for anime
    first, second = data["items"]
    assert first["type"] == "anime" and first["libraryStatus"] == "missing"
    assert first["backdropUrl"].endswith("/fb.jpg") and first["posterUrl"].endswith("/f.jpg")
    assert second["libraryStatus"] == "owned"


def test_tmdb_browse_builds_anime_discover_query(monkeypatch):
    seen = {}

    async def fake_get(path, params):
        seen["path"], seen["params"] = path, params
        return {"results": [{"id": 5, "name": "X"}], "total_pages": 3}, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    rows, pages, status = asyncio.run(tmdb.browse("anime", "popular", 35, 1))
    assert seen["path"] == "/discover/tv"
    assert seen["params"]["with_genres"] == "16,35"
    assert seen["params"]["with_original_language"] == "ja"
    assert rows[0]["category"] == "anime" and pages == 3 and status == "ok"
