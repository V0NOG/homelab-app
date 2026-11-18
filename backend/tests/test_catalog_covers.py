import asyncio
import struct
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.services.books import catalog_covers, covers


def _jpeg(width: int, height: int) -> bytes:
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 17, 8, height, width, 3) + b"\x01\x22\x00\x02\x11\x01\x03\x11\x01"
    return b"\xff\xd8" + sof + b"\x00" * 4096 + b"\xff\xd9"


SHARP = _jpeg(1200, 1800)
SOFT = _jpeg(128, 192)
SQUARE = _jpeg(1200, 1200)


@pytest.fixture(autouse=True)
def settings(tmp_path, monkeypatch):
    s = SimpleNamespace(app_user_data_dir=tmp_path / "userdata", final_books_dir=tmp_path / "Books", google_books_api_key="")
    s.final_books_dir.mkdir()
    monkeypatch.setattr(covers, "get_settings", lambda: s)
    return s


def test_sharp_catalogue_cover_beats_soft_hint(monkeypatch):
    seen = []

    async def urls(title, author="", isbn="", kind="book"):
        seen.append((title, author, kind))
        return ["https://is1-ssl.mzstatic.com/a/1200x1200bb.jpg"]

    async def fetch(url):
        return (SHARP, "image/jpeg") if "mzstatic" in url else (SOFT, "image/jpeg")

    monkeypatch.setattr(catalog_covers, "catalogue_urls", urls)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    path = asyncio.run(catalog_covers.ensure_catalog_cover(
        "Fourth Wing (The Empyrean, #1)", "Rebecca Yarros",
        hint_url="https://books.google.com/books/content?id=x&zoom=1",
    ))
    assert path and covers.image_size(path.read_bytes()) == (1200, 1800)
    assert seen == [("Fourth Wing (The Empyrean, #1)", "Rebecca Yarros", "book")]

    async def boom(*a, **k):
        raise AssertionError("cached cover should be reused")

    monkeypatch.setattr(catalog_covers, "catalogue_urls", boom)
    again = asyncio.run(catalog_covers.ensure_catalog_cover("Fourth Wing (The Empyrean, #1)", "Rebecca Yarros"))
    assert again == path


def test_audiobook_kind_accepts_square_art(monkeypatch):
    async def urls(title, author="", isbn="", kind="book"):
        assert kind == "audiobook"
        return ["https://is1-ssl.mzstatic.com/b/1200x1200bb.jpg"]

    async def fetch(url):
        return SQUARE, "image/jpeg"

    monkeypatch.setattr(catalog_covers, "catalogue_urls", urls)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    path = asyncio.run(catalog_covers.ensure_catalog_cover("Project Hail Mary", "Andy Weir", kind="audiobook"))
    assert path and covers.image_size(path.read_bytes()) == (1200, 1200)
    # The same square image is "odd" for a printed book, not accepted as good.
    assert covers.cover_quality(SQUARE) == "odd"


def test_soft_cover_is_kept_only_when_nothing_better_and_miss_is_remembered(monkeypatch):
    async def urls(*a, **k):
        return ["https://covers.openlibrary.org/b/id/1-L.jpg"]

    async def soft(url):
        return SOFT, "image/jpeg"

    monkeypatch.setattr(catalog_covers, "catalogue_urls", urls)
    monkeypatch.setattr(covers, "fetch_image", soft)
    kept = asyncio.run(catalog_covers.ensure_catalog_cover("Rare Book", ""))
    assert kept and kept.read_bytes() == SOFT

    async def none(*a, **k):
        return []

    monkeypatch.setattr(catalog_covers, "catalogue_urls", none)
    assert asyncio.run(catalog_covers.ensure_catalog_cover("Nothing Anywhere", "")) is None

    async def boom(*a, **k):
        raise AssertionError("recent miss should not look up again")

    monkeypatch.setattr(catalog_covers, "catalogue_urls", boom)
    assert asyncio.run(catalog_covers.ensure_catalog_cover("Nothing Anywhere", "")) is None


def test_title_matching_and_cleaning():
    assert catalog_covers.clean_title("Project Hail Mary (Unabridged) [m4b]") == "Project Hail Mary"
    assert catalog_covers._title_matches("Fourth Wing", "Fourth Wing: The Empyrean Book 1")
    assert not catalog_covers._title_matches("Circe", "Song of Achilles")
    assert catalog_covers._author_matches("Rebecca Yarros", "R. Yarros")
    assert not catalog_covers._author_matches("Andy Weir", "Madeline Miller")
    assert catalog_covers.apple_large("https://is1-ssl.mzstatic.com/x/100x100bb.jpg") == "https://is1-ssl.mzstatic.com/x/800x800bb.jpg"


def test_apple_audiobook_lookup_parses_results(monkeypatch):
    class FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, params=None, headers=None):
            class R:
                status_code = 200

                def __init__(self, data):
                    self._data = data

                def json(self):
                    return self._data

            if "itunes" in url and params.get("media") == "audiobook":
                return R({"results": [
                    {"collectionName": "Something Else", "artistName": "Andy Weir", "artworkUrl100": "https://is1-ssl.mzstatic.com/no/100x100bb.jpg"},
                    {"collectionName": "Project Hail Mary (Unabridged)", "artistName": "Andy Weir", "artworkUrl100": "https://is1-ssl.mzstatic.com/phm/100x100bb.jpg"},
                ]})
            if "openlibrary" in url:
                return R({"docs": [{"title": "Project Hail Mary", "author_name": ["Andy Weir"], "cover_i": 42}]})
            return R({})

    monkeypatch.setattr(catalog_covers.httpx, "AsyncClient", FakeClient)
    urls = asyncio.run(catalog_covers.catalogue_urls("Project Hail Mary", "Andy Weir", kind="audiobook"))
    assert urls[0] == "https://is1-ssl.mzstatic.com/phm/800x800bb.jpg"
    assert "https://covers.openlibrary.org/b/id/42-L.jpg?default=false" in urls
    assert not any("/no/" in u for u in urls)


def test_catalog_cover_endpoint_serves_image_or_generated_card(settings, monkeypatch):
    from app.main import create_app
    from app.routers import books as books_router

    monkeypatch.setattr(books_router, "_require_cover_auth", lambda req: {"sub": "u"})

    async def found(title, author="", isbn="", **k):
        if title == "Circe":
            path = covers._cache_dir() / "x.jpg"
            path.write_bytes(SHARP)
            return path
        return None

    monkeypatch.setattr(catalog_covers, "ensure_catalog_cover", found)
    client = TestClient(create_app())
    ok = client.get("/api/v1/books/catalog-cover", params={"title": "Circe", "author": "Madeline Miller"})
    assert ok.status_code == 200 and ok.content == SHARP
    miss = client.get("/api/v1/books/catalog-cover", params={"title": "Unknown <Book>", "kind": "audiobook"})
    assert miss.status_code == 200
    assert miss.headers["content-type"].startswith("image/svg+xml")
    assert b"Unknown &lt;Book&gt;" in miss.content and b"AUDIOBOOK" in miss.content
    mobile = client.get("/api/v1/books/catalog-cover", params={
        "title": "Unknown Book", "search_result": "true",
        "hint": "https://covers.openlibrary.org/b/id/123456-L.jpg",
    }, follow_redirects=False)
    assert mobile.status_code == 200 and mobile.headers["x-cover-fallback"] == "1"
    assert mobile.headers["content-type"].startswith("image/svg+xml")
    art = client.get("/api/v1/books/catalog-cover", params={"title": "Circe", "art_only": "true"})
    assert art.status_code == 200 and art.content == SHARP
    no_art = client.get("/api/v1/books/catalog-cover", params={"title": "Unknown Book", "art_only": "true"})
    assert no_art.status_code == 404 and no_art.content == b""


def test_library_cover_upgrades_a_soft_cached_cover(settings, monkeypatch):
    rel = "Circe - Madeline Miller.pdf"
    path = settings.final_books_dir / rel
    path.write_bytes(b"%PDF-1.4")
    covers._store(rel, SOFT, "image/jpeg", "old")

    async def lookup(title, author, isbn="", **k):
        return ["https://is1-ssl.mzstatic.com/a/1200x1200bb.jpg"]

    async def fetch(url):
        return SHARP, "image/jpeg"

    monkeypatch.setattr(covers, "_lookup_urls", lookup)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(covers.ensure_cover(path, rel))
    assert stored and covers.image_size(stored.read_bytes()) == (1200, 1800)


def test_catalog_cover_endpoint_never_holds_the_connection(settings, monkeypatch):
    """A slow catalogue lookup must not keep the <img> request open: it
    redirects to the client's CDN thumbnail (known hosts only) or returns the
    title card, and the lookup carries on in the background."""
    from app.main import create_app
    from app.routers import books as books_router

    monkeypatch.setattr(books_router, "_require_cover_auth", lambda req: {"sub": "u"})
    monkeypatch.setattr(books_router, "_CATALOG_COVER_WAIT", 0.05)
    calls = []

    async def slow(title, author="", isbn="", **k):
        calls.append(title)
        await asyncio.sleep(0.5)
        return None

    monkeypatch.setattr(catalog_covers, "ensure_catalog_cover", slow)
    client = TestClient(create_app())
    cdn = client.get(
        "/api/v1/books/catalog-cover",
        params={"title": "Slow Book", "hint": "http://books.google.com/books/content?id=x&zoom=1&edge=curl"},
        follow_redirects=False,
    )
    assert cdn.status_code == 307
    assert cdn.headers["location"].startswith("https://books.google.com/") and "edge=curl" not in cdn.headers["location"]
    other = client.get(
        "/api/v1/books/catalog-cover",
        params={"title": "Slow Book Two", "hint": "https://evil.example.com/x.jpg"},
        follow_redirects=False,
    )
    assert other.status_code == 200 and other.headers["content-type"].startswith("image/svg+xml")
    pending = client.get("/api/v1/books/catalog-cover", params={"title": "Slow Book", "art_only": "true"})
    assert pending.status_code == 202 and pending.headers["cache-control"] == "no-store"


def test_cached_catalog_cover_is_served_without_a_lookup(settings, monkeypatch):
    from app.main import create_app
    from app.routers import books as books_router

    monkeypatch.setattr(books_router, "_require_cover_auth", lambda req: {"sub": "u"})
    covers._store(catalog_covers.catalog_key("Circe", "Madeline Miller"), SHARP, "image/jpeg", "catalog")

    async def boom(*a, **k):
        raise AssertionError("cached cover must not start a lookup")

    monkeypatch.setattr(catalog_covers, "ensure_catalog_cover", boom)
    client = TestClient(create_app())
    res = client.get("/api/v1/books/catalog-cover", params={"title": "Circe", "author": "Madeline Miller"})
    assert res.status_code == 200 and res.content == SHARP
