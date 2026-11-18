import asyncio
import struct
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.services.books import audiobook_covers, covers


def _jpeg(width: int, height: int) -> bytes:
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 17, 8, height, width, 3) + b"\x01\x22\x00\x02\x11\x01\x03\x11\x01"
    return b"\xff\xd8" + sof + b"\x00" * 4096 + b"\xff\xd9"


SQUARE = _jpeg(1200, 1200)
TINY = _jpeg(120, 120)


@pytest.fixture(autouse=True)
def settings(tmp_path, monkeypatch):
    s = SimpleNamespace(app_user_data_dir=tmp_path / "userdata", final_audiobooks_dir=tmp_path / "Audiobooks")
    s.final_audiobooks_dir.mkdir()
    monkeypatch.setattr(covers, "get_settings", lambda: s)

    async def no_lookup(*a, **k):
        return []

    monkeypatch.setattr(covers, "_lookup_urls", no_lookup)
    monkeypatch.setattr(audiobook_covers, "_apple_audiobook_urls", no_lookup)
    return s


def _book(root: Path, name: str = "Andy Weir - Project Hail Mary", tracks: int = 2) -> list[Path]:
    folder = root / name
    folder.mkdir()
    paths = []
    for i in range(tracks):
        p = folder / f"Part {i + 1:02d}.mp3"
        p.write_bytes(b"\x00" * 2048)
        paths.append(p)
    return paths


def test_square_audiobook_art_is_good_quality():
    assert audiobook_covers.cover_quality(SQUARE) == "good"
    assert covers.cover_quality(SQUARE) == "odd"  # the ebook rule would reject it
    assert audiobook_covers.cover_quality(TINY) == "low"


def test_folder_image_is_used_first(settings):
    tracks = _book(settings.final_audiobooks_dir)
    (tracks[0].parent / "cover.jpg").write_bytes(SQUARE)
    stored = asyncio.run(audiobook_covers.ensure_cover(settings.final_audiobooks_dir, "Andy Weir - Project Hail Mary", tracks))
    assert stored and stored.read_bytes() == SQUARE
    assert covers.cached_cover(audiobook_covers.cache_key("Andy Weir - Project Hail Mary")) == stored


def test_embedded_mp3_art_is_used(settings):
    from mutagen.id3 import APIC, ID3

    tracks = _book(settings.final_audiobooks_dir, "Dune")
    tags = ID3()
    tags.add(APIC(encoding=3, mime="image/jpeg", type=3, desc="Cover", data=SQUARE))
    tags.save(str(tracks[0]))
    assert audiobook_covers.embedded_cover(tracks[0]) == (SQUARE, "image/jpeg")
    stored = asyncio.run(audiobook_covers.ensure_cover(settings.final_audiobooks_dir, "Dune", tracks))
    assert stored and stored.read_bytes() == SQUARE


def test_catalogue_lookup_uses_folder_name(settings, monkeypatch):
    tracks = _book(settings.final_audiobooks_dir)
    seen = {}

    async def lookup(title, author, isbn="", **k):
        seen["q"] = (title, author)
        return ["https://example.test/cover.jpg"]

    async def fetch(url):
        return (SQUARE, "image/jpeg")

    monkeypatch.setattr(covers, "_lookup_urls", lookup)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(audiobook_covers.ensure_cover(settings.final_audiobooks_dir, "Andy Weir - Project Hail Mary", tracks))
    assert stored
    assert seen["q"] == ("Project Hail Mary", "Andy Weir")


def test_missing_cover_is_remembered(settings):
    tracks = _book(settings.final_audiobooks_dir, "Circe")
    assert asyncio.run(audiobook_covers.ensure_cover(settings.final_audiobooks_dir, "Circe", tracks)) is None
    assert covers._recent_miss(audiobook_covers.cache_key("Circe"))


def test_cover_endpoint_and_library_url(settings, monkeypatch):
    from app.main import create_app
    from app.routers import books as books_router
    from app.services.media import library_scan
    from app.auth import jwt as jwt_mod

    tracks = _book(settings.final_audiobooks_dir)
    (tracks[0].parent / "folder.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + struct.pack(">II", 800, 800) + b"\x00" * 4096)
    monkeypatch.setattr(books_router, "get_settings", lambda: settings)
    monkeypatch.setattr(books_router, "_require_cover_auth", lambda req: {"sub": "u", "role": "admin"})

    items = library_scan.audiobook_library(settings.final_audiobooks_dir)
    assert items[0]["cover_url"].startswith("/api/v1/books/audiobook-cover?id=Andy%20Weir%20-%20Project%20Hail%20Mary")

    client = TestClient(create_app())
    ok = client.get("/api/v1/books/audiobook-cover", params={"id": "Andy Weir - Project Hail Mary"})
    assert ok.status_code == 200 and ok.content.startswith(b"\x89PNG")
    assert client.get("/api/v1/books/audiobook-cover", params={"id": "../outside"}).status_code == 404
    assert client.get("/api/v1/books/audiobook-cover", params={"id": "__file__:../x.mp3"}).status_code == 400


def test_apple_audiobook_art_beats_embedded_and_folder(settings, monkeypatch):
    tracks = _book(settings.final_audiobooks_dir)
    (tracks[0].parent / "cover.jpg").write_bytes(_jpeg(600, 600))
    apple = _jpeg(800, 800)

    async def apple_urls(title, author):
        assert title == "Project Hail Mary" and author == "Andy Weir"
        return ["https://is1-ssl.mzstatic.com/x/800x800bb.jpg"]

    async def fetch(url):
        return (apple, "image/jpeg")

    monkeypatch.setattr(audiobook_covers, "_apple_audiobook_urls", apple_urls)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(audiobook_covers.ensure_cover(settings.final_audiobooks_dir, "Andy Weir - Project Hail Mary", tracks))
    assert stored and stored.read_bytes() == apple
