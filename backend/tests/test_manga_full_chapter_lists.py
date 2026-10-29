import asyncio

from app.services.manga.sources import comick, registry


def test_comick_reads_every_chapter_page(monkeypatch):
    calls = []

    def fake_get(path, params=None):
        calls.append(params["page"])
        start = (params["page"] - 1) * params["limit"]
        total = 650
        rows = [
            {"hid": f"h{n}", "chap": str(total - n)}
            for n in range(start, min(start + params["limit"], total))
        ]
        return {"chapters": rows}

    monkeypatch.setattr(comick, "_comick_get", fake_get)
    chapters = asyncio.run(comick.ComickSource().get_chapters("series", limit=2000))
    assert calls == [1, 2, 3]
    assert len(chapters) == 650
    assert chapters[-1].chapter == "1"


def test_merge_searches_other_sources_concurrently(monkeypatch):
    started = []

    class Slow:
        def __init__(self, key):
            self.key = key

        async def search(self, title, limit=4):
            started.append(self.key)
            await asyncio.sleep(0.2)
            return []

    sources = {key: Slow(key) for key in ("a", "b", "c", "d")}
    monkeypatch.setattr(registry, "SOURCES", sources)
    monkeypatch.setattr(registry, "enabled_source_keys", lambda explicit=None: list(sources))
    monkeypatch.setattr(registry.store, "get_source_mappings", lambda source, source_id: [])

    async def run():
        loop = asyncio.get_running_loop()
        began = loop.time()
        await registry._mapped_series_candidates({"source": "a", "source_id": "1", "title": "Berserk"}, refresh=False)
        return loop.time() - began

    elapsed = asyncio.run(run())
    assert sorted(started) == ["b", "c", "d"]
    assert elapsed < 0.5


def test_hivetoons_uses_portrait_cover_not_share_card():
    from app.services.manga.sources import hivetoons

    html = """<html><head><meta property="og:title" content="Manager Kim - Hive Toon">
    <meta property="og:image" content="https://hivetoons.org/api/og-image/series/manager-kim/x.webp"></head>
    <body><img src="https://storage.hivetoon.com/public/settings/logo.webp" alt="HiveToons">
    <img alt="Cover of Manager Kim" src="https://storage.hivetoon.com/public/upload/covers/kim.webp"></body></html>"""
    row = hivetoons._parse_series("manager-kim", html)
    assert row.cover_url == "https://storage.hivetoon.com/public/upload/covers/kim.webp"


def test_share_card_covers_are_dropped_from_recommendations():
    payload = {"items": [
        {"title": "A", "cover_url": "https://hivetoons.org/api/og-image/series/a/x.webp"},
        {"title": "B", "cover_url": "https://storage.hivetoon.com/public/upload/b.webp"},
    ]}
    cleaned = registry.clean_covers(payload)
    assert cleaned["items"][0]["cover_url"] == ""
    assert cleaned["items"][1]["cover_url"].endswith("b.webp")


def test_clean_covers_never_blanks_the_cached_payload():
    payload = {"items": [{"title": "A", "cover_url": "https://hivetoons.org/api/og-image/series/a/x.webp"}]}
    registry.clean_covers(payload)
    assert payload["items"][0]["cover_url"].endswith("x.webp")


def test_cached_recommendations_with_share_cards_or_blank_covers_are_rebuilt(monkeypatch):
    share = {"items": [{"title": "A", "cover_url": "https://hivetoons.org/api/og-image/series/a/x.webp"}]}
    blank = {"items": [{"title": "A", "cover_url": ""}, {"title": "B", "cover_url": ""}]}
    good = {"items": [{"title": "B", "cover_url": "https://storage.hivetoon.com/public/upload/b.webp"}]}
    now = registry.time.time()
    for key, payload in (("share", share), ("blank", blank), ("good", good)):
        monkeypatch.setitem(registry._RECOMMENDATION_CACHE, key, (now, payload))
    monkeypatch.setattr(registry, "_recommendation_cache_path", lambda key: __import__("pathlib").Path("/nonexistent") / key)
    assert registry._recommendation_cache_get("share") is None
    assert registry._recommendation_cache_get("blank") is None
    assert registry._recommendation_cache_get("good") is good
