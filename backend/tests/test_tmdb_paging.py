import asyncio

from app.services.media import tmdb


def test_popular_fetches_extra_pages_and_dedupes(monkeypatch):
    calls = []

    async def fake_get(path, params):
        page = params.get("page", 1)
        calls.append(page)
        start = (page - 1) * 20
        # page 2 repeats one id from page 1, as TMDB sometimes does
        rows = [{"id": start + i} for i in range(20)]
        if page == 2:
            rows[0] = {"id": 0}
        return {"results": rows}, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    rows, status = asyncio.run(tmdb.popular("tv", limit=60))
    assert status == "ok"
    assert sorted(calls) == [1, 2, 3]
    ids = [row["id"] for row in rows]
    assert len(ids) == len(set(ids)) == 59
    assert all(row["media_type"] == "tv" for row in rows)


def test_small_limit_uses_one_page(monkeypatch):
    calls = []

    async def fake_get(path, params):
        calls.append(params.get("page"))
        return {"results": [{"id": i} for i in range(20)]}, "ok"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    rows, _ = asyncio.run(tmdb.top_rated("movie", limit=12))
    assert calls == [1] and len(rows) == 12


def test_failed_pages_report_status(monkeypatch):
    async def fake_get(path, params):
        return {}, "TMDB_API_KEY not set"

    monkeypatch.setattr(tmdb, "_get", fake_get)
    rows, status = asyncio.run(tmdb.discover_anime(limit=40))
    assert rows == [] and status == "TMDB_API_KEY not set"
