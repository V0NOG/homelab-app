import asyncio

from app.services.manga import discover


def _media(mid, title, genres=("Action",), country="JP", adult=False):
    return {
        "id": mid,
        "title": {"english": title, "romaji": title + " R"},
        "synonyms": [],
        "coverImage": {"extraLarge": f"https://s4.anilist.co/file/{mid}.jpg", "large": "", "color": "#123456"},
        "genres": list(genres),
        "averageScore": 80,
        "popularity": 1000,
        "chapters": 100,
        "status": "RELEASING",
        "format": "MANGA",
        "countryOfOrigin": country,
        "startDate": {"year": 2020},
        "isAdult": adult,
    }


def test_discover_builds_personal_and_genre_rows(monkeypatch, tmp_path):
    monkeypatch.setattr(discover, "_cache_path", lambda key: tmp_path / (key.replace(":", "_") + ".json"))
    discover._MEMORY_CACHE.clear()
    queries = []

    async def fake_query(query):
        queries.append(query)
        if "s0:" in query:
            page = {"media": [_media(i, f"Title {i}") for i in range(1, 30)]}
            return {
                "trending": page, "popular": page, "top": page, "manhwa": page, "ongoing": page, "finished": page,
                "s0": {
                    "id": 999, "genres": ["Fantasy", "Action"],
                    "recommendations": {"nodes": [
                        {"rating": 5, "mediaRecommendation": _media(100 + i, f"Rec {i}")} for i in range(8)
                    ] + [
                        {"rating": 5, "mediaRecommendation": _media(200, "Solo Leveling")},
                        {"rating": 5, "mediaRecommendation": _media(201, "Adult", adult=True)},
                    ]},
                },
            }
        return {f"g{i}": {"media": [_media(300 + i * 40 + n, f"Genre {i} {n}") for n in range(20)]} for i in range(3)}

    monkeypatch.setattr(discover, "_query", fake_query)
    library = [{"title": "Solo Leveling"}]
    payload = asyncio.run(discover.discover(library, owner="reader-a"))
    keys = [s["key"] for s in payload["sections"]]
    assert keys[0] == "because:solo leveling"
    assert "trending" in keys and "popular" in keys and "manhwa" in keys
    assert payload["genres"][:2] == ["Fantasy", "Action"]
    assert any(k.startswith("genre:fantasy") for k in keys)
    because = payload["sections"][0]
    titles = [item["title"] for item in because["items"]]
    assert "Solo Leveling" not in titles and "Adult" not in titles
    assert because["items"][0]["source"] == "anilist"
    assert because["items"][0]["cover_url"].startswith("https://s4.anilist.co/")
    # Rows avoid repeating the same series when there are enough fresh ones.
    trending = {i["source_id"] for i in payload["sections"][1]["items"]}
    popular = next(s for s in payload["sections"] if s["key"] == "popular")
    assert not trending & {i["source_id"] for i in popular["items"]}
    # Second call is served from the cache.
    asyncio.run(discover.discover(library, owner="reader-a"))
    assert len(queries) == 2
    asyncio.run(discover.discover(library, owner="reader-b"))
    assert len(queries) == 4


def test_discover_reports_errors_without_caching(monkeypatch, tmp_path):
    monkeypatch.setattr(discover, "_cache_path", lambda key: tmp_path / "c.json")
    discover._MEMORY_CACHE.clear()

    async def boom(query):
        raise RuntimeError("down")

    monkeypatch.setattr(discover, "_query", boom)
    payload = asyncio.run(discover.discover([]))
    assert payload["sections"] == []
    assert payload["errors"][0]["source"] == "anilist"
    assert not discover._MEMORY_CACHE


def test_anilist_covers_are_proxyable():
    from app.routers import manga
    assert manga._allowed_image_host("s4.anilist.co")


def test_query_retries_once_and_names_the_error(monkeypatch):
    calls = []

    async def flaky(query):
        calls.append(query)
        if len(calls) == 1:
            raise TimeoutError()
        return {"ok": True}

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(discover, "_query_once", flaky)
    monkeypatch.setattr(discover.asyncio, "sleep", no_sleep)
    assert asyncio.run(discover._query("q")) == {"ok": True}

    async def always(query):
        raise TimeoutError()

    monkeypatch.setattr(discover, "_query_once", always)
    try:
        asyncio.run(discover._query("q"))
    except RuntimeError as exc:
        assert "TimeoutError" in str(exc)
    else:
        raise AssertionError("expected failure")


def test_partial_results_are_not_cached(monkeypatch, tmp_path):
    monkeypatch.setattr(discover, "_cache_path", lambda key: tmp_path / "c.json")
    discover._MEMORY_CACHE.clear()

    async def fake_query(query):
        if "genre:" in query:
            raise RuntimeError("TimeoutError")
        page = {"media": [_media(i, f"T {i}") for i in range(1, 30)]}
        return {"trending": page, "popular": page, "top": page, "manhwa": page, "ongoing": page, "finished": page}

    monkeypatch.setattr(discover, "_query", fake_query)
    payload = asyncio.run(discover.discover([]))
    assert payload["sections"] and payload["errors"]
    assert not discover._MEMORY_CACHE
