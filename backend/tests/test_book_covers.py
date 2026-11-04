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

    monkeypatch.setattr(covers, "_lookup_url", no_lookup)
    stored = asyncio.run(covers.ensure_cover(path, "Book.epub"))
    assert stored and stored.read_bytes() == JPEG
    assert covers.cached_cover("Book.epub") == stored


def test_ensure_cover_falls_back_to_catalogue_and_remembers_misses(settings, monkeypatch):
    path = _epub(settings.final_books_dir / "Fourth Wing - Rebecca Yarros.epub", with_cover=False)
    seen = []

    async def lookup(title, author, isbn=""):
        seen.append((title, author))
        return "https://covers.example/fw.jpg"

    async def fetch(url):
        return JPEG, "image/jpeg"

    monkeypatch.setattr(covers, "_lookup_url", lookup)
    monkeypatch.setattr(covers, "fetch_image", fetch)
    stored = asyncio.run(covers.ensure_cover(path, path.name))
    assert stored and seen[0] == ("Fourth Wing", "Rebecca Yarros")

    other = _epub(settings.final_books_dir / "Unknown.epub", with_cover=False)

    async def none(*a, **k):
        return ""

    monkeypatch.setattr(covers, "_lookup_url", none)
    assert asyncio.run(covers.ensure_cover(other, other.name)) is None

    async def boom(*a, **k):
        raise AssertionError("recent miss should not look up again")

    monkeypatch.setattr(covers, "_lookup_url", boom)
    assert asyncio.run(covers.ensure_cover(other, other.name)) is None


def test_generated_placeholder_is_never_used_as_cover(settings, monkeypatch):
    path = _epub(settings.final_books_dir / "B.epub", with_cover=False)

    async def fetch(url):
        raise AssertionError("data: URLs must not be fetched")

    async def none(*a, **k):
        return ""

    monkeypatch.setattr(covers, "fetch_image", fetch)
    monkeypatch.setattr(covers, "_lookup_url", none)
    assert asyncio.run(covers.ensure_cover(path, "B.epub", hint_url="data:image/svg+xml,abc")) is None


def test_guess_identity_from_filenames():
    assert covers.guess_identity("_OceanofPDF.com_Fourth_Wing_-_Rebecca_Yarros.epub") == ("Fourth Wing", "Rebecca Yarros")
    assert covers.guess_identity("Circe (2).epub") == ("Circe", "")
