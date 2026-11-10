import asyncio
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.books import covers

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 4096


@pytest.fixture(autouse=True)
def settings(tmp_path, monkeypatch):
    s = SimpleNamespace(app_user_data_dir=tmp_path / "userdata", final_books_dir=tmp_path / "Books")
    s.final_books_dir.mkdir()
    monkeypatch.setattr(covers, "get_settings", lambda: s)
    return s


def _epub(path: Path, with_cover: bool = True) -> Path:
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
        manifest = '<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>'
        meta = ""
        if with_cover:
            manifest += '<item id="img1" href="images/front.jpg" media-type="image/jpeg"/>'
            meta = '<meta name="cover" content="img1"/>'
            z.writestr("OEBPS/images/front.jpg", JPEG)
        z.writestr("OEBPS/content.opf", f'<package xmlns="http://www.idpf.org/2007/opf"><metadata>{meta}</metadata><manifest>{manifest}</manifest></package>')
        z.writestr("OEBPS/ch1.xhtml", "<html/>")
    return path


def test_epub2_meta_cover_is_extracted(settings):
    path = _epub(settings.final_books_dir / "Book.epub")
    data, mime = covers.extract_epub_cover(path)
    assert mime == "image/jpeg" and data == JPEG


def test_ensure_cover_prefers_embedded_and_caches(settings, monkeypatch):
    path = _epub(settings.final_books_dir / "Book.epub")

    async def no_lookup(*a, **k):
        raise AssertionError("embedded cover should win")

    monkeypatch.setattr(covers, "_lookup_urls", no_lookup)
    stored = asyncio.run(covers.ensure_cover(path, "Book.epub"))
    assert stored and stored.read_bytes() == JPEG
    assert covers.cached_cover("Book.epub") == stored


def test_ensure_cover_falls_back_to_catalogue_and_remembers_misses(settings, monkeypatch):
    path = _epub(settings.final_books_dir / "Fourth Wing - Rebecca Yarros.epub", with_cover=False)
    seen = []

    async def lookup(title, author, isbn="", **k):
        seen.append((title, author))
        return ["https://covers.example/fw.jpg"]

    async def fetch(url):
        return JPEG, "image/jpeg"

    monkeypatch.setattr(covers, "_lookup_urls", lookup)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(covers.ensure_cover(path, path.name))
    assert stored and seen[0] == ("Fourth Wing", "Rebecca Yarros")

    other = _epub(settings.final_books_dir / "Unknown.epub", with_cover=False)

    async def none(*a, **k):
        return []

    monkeypatch.setattr(covers, "_lookup_urls", none)
    assert asyncio.run(covers.ensure_cover(other, other.name)) is None

    async def boom(*a, **k):
        raise AssertionError("recent miss should not look up again")

    monkeypatch.setattr(covers, "_lookup_urls", boom)
    assert asyncio.run(covers.ensure_cover(other, other.name)) is None


def test_generated_placeholder_is_never_used_as_cover(settings, monkeypatch):
    path = _epub(settings.final_books_dir / "B.epub", with_cover=False)

    async def fetch(url):
        raise AssertionError("data: URLs must not be fetched")

    async def none(*a, **k):
        return []

    monkeypatch.setattr(covers, "fetch_image", fetch)
    monkeypatch.setattr(covers, "_lookup_urls", none)
    assert asyncio.run(covers.ensure_cover(path, "B.epub", hint_url="data:image/svg+xml,abc")) is None


def test_guess_identity_from_filenames():
    assert covers.guess_identity("_OceanofPDF.com_Fourth_Wing_-_Rebecca_Yarros.epub") == ("Fourth Wing", "Rebecca Yarros")
    assert covers.guess_identity("Circe (2).epub") == ("Circe", "")


def _jpeg(width: int, height: int) -> bytes:
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03" + b"\x00" * 9
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00" + sof + b"0" * 4096


def _epub_with_images(path: Path, images: dict[str, bytes], cover: str = "") -> Path:
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
        manifest = "".join(f'<item id="i{n}" href="{name}" media-type="image/jpeg"/>' for n, name in enumerate(images))
        meta = ""
        if cover:
            meta = f'<meta name="cover" content="i{list(images).index(cover)}"/>'
        for name, data in images.items():
            z.writestr(f"OEBPS/{name}", data)
        z.writestr("OEBPS/content.opf", f'<package xmlns="http://www.idpf.org/2007/opf"><metadata>{meta}</metadata><manifest>{manifest}</manifest></package>')
    return path


def test_image_size_and_quality():
    assert covers.image_size(_jpeg(800, 1200)) == (800, 1200)
    png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + (600).to_bytes(4, "big") + (900).to_bytes(4, "big") + b"0" * 2000
    assert covers.image_size(png) == (600, 900)
    assert covers.cover_quality(_jpeg(800, 1200)) == "good"
    assert covers.cover_quality(_jpeg(180, 270)) == "low"
    assert covers.cover_quality(_jpeg(500, 500)) == "odd"
    assert covers.cover_quality(_jpeg(1200, 300)) == "odd"
    assert covers.cover_quality(JPEG) == "unknown"


def test_undeclared_logo_or_illustration_is_not_used_as_cover(settings):
    path = _epub_with_images(settings.final_books_dir / "Logo.epub", {"images/oceanlogo.jpg": _jpeg(600, 600), "images/map.jpg": _jpeg(1400, 900)})
    assert covers.extract_epub_cover(path) is None
    good = _epub_with_images(settings.final_books_dir / "Plate.epub", {"images/logo.jpg": _jpeg(600, 600), "images/front.jpg": _jpeg(700, 1050)})
    data, _mime = covers.extract_epub_cover(good)
    assert covers.image_size(data) == (700, 1050)


def test_low_resolution_embedded_cover_is_replaced_by_sharp_catalogue_art(settings, monkeypatch):
    path = _epub_with_images(settings.final_books_dir / "Circe - Madeline Miller.epub", {"cover.jpg": _jpeg(200, 300)}, cover="cover.jpg")
    big = _jpeg(1200, 1800)

    async def lookup(title, author, isbn="", **k):
        return ["https://is1-ssl.mzstatic.com/a/1200x1200bb.jpg"]

    async def fetch(url):
        return big, "image/jpeg"

    monkeypatch.setattr(covers, "_lookup_urls", lookup)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(covers.ensure_cover(path, path.name))
    assert stored and covers.image_size(stored.read_bytes()) == (1200, 1800)


def test_low_resolution_cover_is_kept_when_nothing_better_exists(settings, monkeypatch):
    small = _jpeg(200, 300)
    path = _epub_with_images(settings.final_books_dir / "Rare.epub", {"cover.jpg": small}, cover="cover.jpg")

    async def none(*a, **k):
        return []

    monkeypatch.setattr(covers, "_lookup_urls", none)
    stored = asyncio.run(covers.ensure_cover(path, path.name))
    assert stored and stored.read_bytes() == small


def test_catalogue_thumbnails_are_upgraded_to_large_images():
    assert covers.upgrade_cover_url("https://covers.openlibrary.org/b/id/1-M.jpg?default=false") == "https://covers.openlibrary.org/b/id/1-L.jpg?default=false"
    assert covers.upgrade_cover_url("https://is1-ssl.mzstatic.com/x/600x600bb.jpg") == "https://is1-ssl.mzstatic.com/x/1200x1200bb.jpg"
    google = covers.upgrade_cover_url("https://books.google.com/books/content?id=a&printsec=frontcover&img=1&zoom=1&edge=curl")
    assert "edge=curl" not in google and "fife=w800-h1200" in google
