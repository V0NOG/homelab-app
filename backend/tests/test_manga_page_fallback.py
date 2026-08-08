import asyncio
from urllib.parse import urlparse

from app.services.manga import store
from app.routers import manga as manga_router
from app.services.manga.image_hosts import is_mgeko_image_cdn
from app.services.manga.sources import registry


class _PageSource:
    def __init__(self, url: str):
        self.url = url
        self.calls: list[str] = []

    async def get_chapter_pages(self, chapter_id: str, data_saver: bool = True):
        self.calls.append(chapter_id)
        return {
            "source": "fake",
            "chapter_id": chapter_id,
            "data_saver": data_saver,
            "pages": [{"index": 0, "url": self.url}],
        }


def test_numbered_mgeko_image_hosts_are_allowed_with_the_mgeko_referer():
    for host in ("imgsrv4.com", "imgsrv5.com", "imgsrv27.com"):
        assert is_mgeko_image_cdn(host)
        assert manga_router._allowed_image_host(host)
        assert manga_router._image_referer(urlparse(f"https://{host}/chapter/1.jpg")) == "https://www.mgeko.cc/"
        assert registry._page_headers(f"https://{host}/chapter/1.jpg")["Referer"] == "https://www.mgeko.cc/"

    assert not is_mgeko_image_cdn("imgsrv.com")
    assert not manga_router._allowed_image_host("imgsrv5.com.example.org")


def test_chapter_pages_use_working_primary_source(monkeypatch):
    primary = _PageSource("https://primary.example/1.jpg")
    monkeypatch.setattr(registry, "SOURCES", {"primary": primary})
    monkeypatch.setattr(registry, "_page_image_available", lambda _url: asyncio.sleep(0, result=True))
    monkeypatch.setattr(registry, "_fallback_chapter_pages", lambda *_args: asyncio.sleep(0, result=None))

    result = asyncio.run(registry.get_chapter_pages("primary", "chapter-7"))

    assert result["pages"][0]["url"] == "https://primary.example/1.jpg"
    assert "fallback" not in result


def test_chapter_pages_fall_back_to_mapped_same_chapter(monkeypatch):
    primary = _PageSource("https://broken.example/1.jpg")
    alternate = _PageSource("https://working.example/1.jpg")
    monkeypatch.setattr(registry, "SOURCES", {"primary": primary, "alternate": alternate})
    monkeypatch.setattr(registry.store, "get_chapter", lambda *_args: {
        "source": "primary",
        "source_id": "primary-chapter-100",
        "series_source_id": "primary-series",
        "chapter": "100",
        "chapter_number": 100.0,
    })
    monkeypatch.setattr(registry.store, "get_related_source_mappings", lambda *_args: [{
        "source": "alternate",
        "source_id": "alternate-series",
        "title": "The same title",
    }])

    async def fake_chapters(source, source_id, refresh=False, limit=200):
        assert (source, source_id) == ("alternate", "alternate-series")
        return {"chapters": [{
            "source": "alternate",
            "source_id": "alternate-chapter-100",
            "series_source_id": "alternate-series",
            "chapter": "100",
            "chapter_number": 100.0,
        }]}

    async def image_available(url):
        return "working.example" in url

    monkeypatch.setattr(registry, "get_chapters", fake_chapters)
    monkeypatch.setattr(registry, "_page_image_available", image_available)

    result = asyncio.run(registry.get_chapter_pages("primary", "primary-chapter-100"))

    assert result["fallback"] is True
    assert result["fallback_source"] == "alternate"
    assert result["requested_source"] == "primary"
    assert result["requested_chapter_id"] == "primary-chapter-100"
    assert result["pages"][0]["url"] == "https://working.example/1.jpg"
    assert alternate.calls == ["alternate-chapter-100"]


def test_related_source_mappings_work_from_either_side(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "_db_path", lambda: tmp_path / "manga.sqlite3")
    store.upsert_source_mapping("mgeko", "series-a", "mangakatana", "series-b", "Same title", 0.9)
    store.upsert_source_mapping("mgeko", "series-a", "asurascans", "series-c", "Same title", 0.8)

    direct = store.get_related_source_mappings("mgeko", "series-a")
    reverse = store.get_related_source_mappings("mangakatana", "series-b")

    assert {(row["source"], row["source_id"]) for row in direct} == {
        ("mangakatana", "series-b"),
        ("asurascans", "series-c"),
    }
    assert {(row["source"], row["source_id"]) for row in reverse} == {
        ("mgeko", "series-a"),
        ("asurascans", "series-c"),
    }
