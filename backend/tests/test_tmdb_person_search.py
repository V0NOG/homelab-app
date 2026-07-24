import asyncio

from app.services.media import tmdb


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
                {"id": 12, "media_type": "tv", "name": "Small Show", "popularity": 2},
            ],
            "crew": [{**duplicate, "job": "Producer"}],
        }, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    items, status = asyncio.run(tmdb.search_person_credits("Example Actor", limit=8))

    assert status == "ok"
    assert [item["id"] for item in items] == [11, 12]
    assert items[0]["_matched_person"] == "Example Actor"
    assert items[0]["_matched_job"] == "Lead"
