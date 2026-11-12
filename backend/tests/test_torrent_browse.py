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


def test_movie_and_tv_picks_use_only_the_current_viewers_activity(monkeypatch):
    async def watched(user, limit):
        base = 10 if user == "jellyfin-a" else 20
        return [{"title": f"Movie {base}", "type": "movie", "tmdbId": base},
                {"title": f"Show {base}", "type": "tv", "tmdbId": base + 1}]

    async def favorites(user, limit):
        return []

    async def lookup(title, limit):
        raise AssertionError(f"Unowned request used as a seed: {title}")

    async def related(kind, ident, source, limit):
        return [{"title": f"{kind} pick {ident}"}], "ok"

    async def section(ident, title, subtitle, items, **kwargs):
        return {"id": ident, "items": items}

    monkeypatch.setattr(torrents_router.user_lists, "list_items", lambda *args, **kwargs: [])
    monkeypatch.setattr(torrents_router.jellyfin, "played_items", watched)
    monkeypatch.setattr(torrents_router.jellyfin, "favorite_items", favorites)
    monkeypatch.setattr(torrents_router.dl_queue, "all_items", lambda _: [
        {"title": "Shared import", "category": "movie"},
        {"title": "Another viewer's request", "category": "tv", "requested_by": "someone-else"},
    ])
    monkeypatch.setattr(tmdb, "search_multi", lookup)
    monkeypatch.setattr(tmdb, "related", related)
    monkeypatch.setattr(torrents_router, "_torrent_recommendation_section", section)
    a = asyncio.run(torrents_router._personalized_torrent_sections("a", jellyfin_id="jellyfin-a"))
    b = asyncio.run(torrents_router._personalized_torrent_sections("b", jellyfin_id="jellyfin-b"))
    assert [row["items"][0]["title"] for row in a] == ["tv pick 11", "movie pick 10"]
    assert [row["items"][0]["title"] for row in b] == ["tv pick 21", "movie pick 20"]
