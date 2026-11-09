import asyncio

from app.services.manga.schemas import MangaChapter
from app.services.manga.sources import mangakatana, mgeko, registry


def test_mgeko_listing_reads_lazy_cover_past_placeholder():
    html = """
    <li class="swiper-slide novel-item">
      <a href="/manga/a-wimps-strategy-guide-to-conquer-the-tower/">
        <figure class="novel-cover"><img alt="A Wimp's Strategy Guide" class="lazy"
          data-src="https://imgsrv5.com/avatar/288x412/media/manga_covers/01KCBW4X-optimized.webp"
          src="https://imgsrv5.com/avatar/157x211/media/manga_covers/default-placeholder.png"/></figure>
      </a>
    </li>
    """
    rows = mgeko._parse_listing(html, 10)
    assert rows and rows[0].cover_url == "https://imgsrv5.com/avatar/288x412/media/manga_covers/01KCBW4X-optimized.webp"


def test_mgeko_chapter_titles_drop_suffix_and_age():
    assert mgeko._chapter_title("1-eng-li 21 hours, 47 minutes") == ""
    assert mgeko._chapter_title("Chapter 341-eng-li 2 days, 19 hours") == ""
    assert mgeko._chapter_title("Chapter 12 The Return") == "The Return"


def test_mangakatana_search_matches_title_words_only():
    assert mangakatana._title_matches("overpowered job changes", "Overpowered Through Job Changes: I Changed Classes")
    assert not mangakatana._title_matches("overpowered job changes", "Sakamoto Days")
    assert mangakatana._title_matches("solo", "Solo Leveling")


def test_empty_scrape_keeps_stored_chapters(monkeypatch):
    stored = [{"source": "mgeko", "source_id": "s-chapter-1", "series_source_id": "s", "chapter": "1", "chapter_number": 1.0, "title": ""}]

    class EmptySource:
        async def get_chapters(self, source_id, limit=200):
            return []

    replaced = []
    monkeypatch.setitem(registry.SOURCES, "mgeko", EmptySource())
    monkeypatch.setattr(registry.store, "get_chapters", lambda source, source_id: stored)
    monkeypatch.setattr(registry.store, "replace_chapters", lambda *a: replaced.append(a))

    result = asyncio.run(registry.get_chapters("mgeko", "s", refresh=True, limit=2000))
    assert result["chapters"] == stored
    assert replaced == []


def test_failed_scrape_falls_back_to_stored_chapters(monkeypatch):
    stored = [{"source": "mgeko", "source_id": "s-chapter-1", "series_source_id": "s", "chapter": "1", "chapter_number": 1.0, "title": ""}]

    class BrokenSource:
        async def get_chapters(self, source_id, limit=200):
            raise RuntimeError("blocked")

    monkeypatch.setitem(registry.SOURCES, "mgeko", BrokenSource())
    monkeypatch.setattr(registry.store, "get_chapters", lambda source, source_id: stored)
    result = asyncio.run(registry.get_chapters("mgeko", "s", refresh=True, limit=2000))
    assert result["chapters"] == stored
