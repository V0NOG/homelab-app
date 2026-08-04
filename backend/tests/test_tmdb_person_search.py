import asyncio

from app.services.media import tmdb


def test_movie_search_retries_without_an_incorrect_trailing_year(monkeypatch):
    calls = []

    async def fake_get(path, params):
        calls.append(params["query"])
        if params["query"] == "Drunken Master 1980":
            return {"results": []}, "ok"
        return {"results": [{
            "id": 11230,
            "title": "Drunken Master",
            "release_date": "1978-10-05",
        }]}, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    items, status = asyncio.run(tmdb.search_movie("Drunken Master 1980"))

    assert calls == ["Drunken Master 1980", "Drunken Master"]
    assert items[0]["title"] == "Drunken Master"
    assert "title fallback" in status


def test_person_search_returns_ranked_deduplicated_credits(monkeypatch):
    async def fake_get(path, params):
        if path == "/search/person":
            return {"results": [{"id": 7, "name": "Example Actor"}]}, "ok"
        assert path == "/person/7/combined_credits"
        duplicate = {
            "id": 11,
            "media_type": "movie",
            "title": "Popular Film",
            "popularity": 90,
            "vote_count": 1000,
            "poster_path": "/poster.jpg",
        }
        return {
            "cast": [
                {**duplicate, "character": "Lead"},
                {"id": 12, "media_type": "tv", "name": "Popular Talk Show", "popularity": 200},
            ],
            "crew": [{**duplicate, "job": "Producer"}],
        }, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    items, status = asyncio.run(tmdb.search_person_credits("Example Actor", limit=8))

    assert status == "ok"
    assert [item["id"] for item in items] == [11, 12]
    assert items[0]["_matched_person"] == "Example Actor"
    assert items[0]["_matched_job"] == "Lead"


def test_person_search_can_return_full_actor_filmography_page(monkeypatch):
    async def fake_get(path, params):
        if path == "/search/person":
            return {"results": [{"id": 8, "name": "Prolific Actor"}]}, "ok"
        return {"cast": [
            {
                "id": index,
                "media_type": "movie",
                "title": f"Film {index}",
                "popularity": 100 - index,
                "poster_path": f"/{index}.jpg",
                "character": "Lead",
            }
            for index in range(1, 41)
        ]}, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    items, status = asyncio.run(tmdb.search_person_credits("Prolific Actor", limit=30))

    assert status == "ok"
    assert len(items) == 30
    assert all(item["_matched_person"] == "Prolific Actor" for item in items)
