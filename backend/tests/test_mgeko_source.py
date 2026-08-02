import asyncio

from app.services.manga.schemas import MangaSearchResult
from app.services.manga.sources import mgeko, registry


def test_mgeko_listing_ignores_generic_pinned_title():
    html = """
    <div class="novel-item">
      <a href="/manga/the-regressed-mercenarys-machinations/" title="Manga Pinned">Pinned</a>
      <h3 class="novel-title"><a href="/manga/the-regressed-mercenarys-machinations/">The Regressed Mercenary's Machinations</a></h3>
      <img src="/covers/mercenary.jpg" alt="The Regressed Mercenary's Machinations" />
      <div class="novel-stats">Ch. 47</div>
    </div>
    """

    row = mgeko._search_row(mgeko.BeautifulSoup(html, "html.parser").select_one(".novel-item"))

    assert row is not None
    assert row.title == "The Regressed Mercenary's Machinations"
    assert row.latest_chapter == "47"


def test_registry_hydrates_lightweight_cached_series(monkeypatch):
    class FakeSource:
        async def get_series(self, source_id):
            return MangaSearchResult(
                source="mgeko",
                source_id=source_id,
                title="Correct series title",
                description="A complete synopsis loaded from the series detail page.",
            )

    saved = []
    monkeypatch.setattr(registry, "SOURCES", {"mgeko": FakeSource()})
    monkeypatch.setattr(registry.store, "get_series", lambda *_args: {
        "source": "mgeko",
        "source_id": "correct-series",
        "title": "Manga Pinned",
        "description": "",
        "authors": [],
        "artists": [],
        "aliases": [],
        "tags": [],
    })
    monkeypatch.setattr(registry.store, "upsert_series", saved.append)

    series = asyncio.run(registry.get_series("mgeko", "correct-series"))

    assert series["title"] == "Correct series title"
    assert series["description"].startswith("A complete synopsis")
    assert saved and saved[0]["title"] == "Correct series title"
