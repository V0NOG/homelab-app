import asyncio

from app.services.manga.schemas import MangaSearchResult
from app.services.manga.sources import registry


def test_query_recommendations_exclude_seed_and_return_related(monkeypatch):
    calls = []

    async def fake_search_all(query, limit=20, source_keys=None):
        calls.append((query, tuple(source_keys or [])))
        if query == "Solo Leveling":
            return {
                "results": [
                    {
                        "source": "mangakatana",
                        "source_id": "solo",
                        "id": "mangakatana:solo",
                        "title": "Solo Leveling",
                        "aliases": ["Only I Level Up"],
                        "tags": ["Action", "Dungeon"],
                        "latest_chapter": "200",
                        "chapter_count": 200,
                    }
                ],
                "errors": [],
            }
        return {
            "results": [
                {
                    "source": "mangakatana",
                    "source_id": "returner",
                    "id": "mangakatana:returner",
                    "title": "The Returner Dungeon Hunter",
                    "aliases": [],
                    "tags": ["Action", "Dungeon"],
                    "cover_url": "https://example.test/cover.jpg",
                    "latest_chapter": "80",
                    "chapter_count": 80,
                },
                {
                    "source": "mangakatana",
                    "source_id": "solo-copy",
                    "id": "mangakatana:solo-copy",
                    "title": "Solo Leveling",
                    "aliases": [],
                    "tags": ["Action"],
                    "latest_chapter": "200",
                    "chapter_count": 200,
                },
            ],
            "errors": [],
        }

    monkeypatch.setattr(registry, "search_all", fake_search_all)
    monkeypatch.setattr(registry, "list_sources", lambda: [
        {"key": "mangakatana", "label": "MangaKatana", "homepage": "", "enabled": True, "priority": 1}
    ])

    data = asyncio.run(registry.recommendations([], limit=8, query="Solo Leveling", source_keys=["mangakatana"]))

    assert data["query"] == "Solo Leveling"
    assert [item["title"] for item in data["items"]] == ["The Returner Dungeon Hunter"]
    assert data["items"][0]["reason"]
    assert ("Solo Leveling", ("mangakatana",)) in calls


def test_default_recommendations_still_use_popular_sources(monkeypatch):
    class FakeSource:
        label = "Fake Manga"

        async def popular(self, limit=20):
            return [
                MangaSearchResult(
                    source="mgeko",
                    source_id="new",
                    title="New Popular Series",
                    latest_chapter="12",
                    chapter_count=12,
                )
            ]

    monkeypatch.setattr(registry, "SOURCES", {"mgeko": FakeSource()})
    monkeypatch.setattr(registry, "list_sources", lambda: [
        {"key": "mgeko", "label": "Fake Manga", "homepage": "", "enabled": True, "priority": 1}
    ])
    monkeypatch.setattr(registry.store, "upsert_series", lambda _payload: None)

    data = asyncio.run(registry.recommendations([], limit=4))

    assert [item["title"] for item in data["items"]] == ["New Popular Series"]
    assert data["items"][0]["reason"] == "Recently updated on Fake Manga"


def test_default_recommendations_do_not_wait_for_a_stalled_source(monkeypatch):
    class SlowSource:
        label = "Slow Manga"

        async def popular(self, limit=20):
            await asyncio.sleep(0.05)
            return []

    monkeypatch.setattr(registry, "SOURCES", {"slow": SlowSource()})
    monkeypatch.setattr(registry, "list_sources", lambda: [
        {"key": "slow", "label": "Slow Manga", "homepage": "", "enabled": True, "priority": 1}
    ])
    monkeypatch.setattr(registry, "_POPULAR_SOURCE_TIMEOUT_SECONDS", 0.005)
    registry._RECOMMENDATION_CACHE.clear()

    data = asyncio.run(registry.recommendations([], limit=4, source_keys=["slow"]))

    assert data["items"] == []
    assert data["errors"] and data["errors"][0]["source"] == "slow"
