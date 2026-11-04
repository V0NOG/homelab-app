import io
import zipfile
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.deps import require_auth
from app.routers import books
from app.services.books import activity as book_activity
from app.services.books import covers as book_covers


@pytest.fixture()
def client(tmp_path, monkeypatch):
    settings = SimpleNamespace(
        final_books_dir=tmp_path / "Books",
        final_audiobooks_dir=tmp_path / "Audiobooks",
        app_user_data_dir=tmp_path / "data",
        min_free_gb=0,
    )
    monkeypatch.setattr(books, "get_settings", lambda: settings)
    recorded = []
    monkeypatch.setattr(book_activity, "record", lambda *a, **k: recorded.append(a) or {})

    async def no_cover(*a, **k):
        return None

    monkeypatch.setattr(book_covers, "ensure_cover", no_cover)
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    app.dependency_overrides[require_auth] = lambda: {"sub": "alex", "display_name": "Alex", "role": "user"}
    c = TestClient(app)
    c.settings = settings
    c.recorded = recorded
    return c


def _epub() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", "<container/>")
        z.writestr("OEBPS/content.opf", "<package/>")
        z.writestr("OEBPS/ch1.xhtml", "<html><body><p>Hello</p></body></html>")
    return buf.getvalue()


def test_any_user_can_add_an_ebook_and_it_shows_in_their_library(client):
    res = client.post("/api/v1/books/upload", data={"kind": "book"}, files={"file": ("Circe - Madeline Miller.epub", _epub(), "application/epub+zip")})
    assert res.status_code == 200, res.text
    item = res.json()["item"]
    assert item["rel"] == "Circe - Madeline Miller.epub"
    assert (client.settings.final_books_dir / item["rel"]).is_file()
    assert item["cover_url"].startswith("/api/v1/books/library-cover")
    assert client.recorded and client.recorded[0][2] == "library_download"


def test_audiobook_parts_share_one_folder(client):
    for name in ("Part 01.mp3", "Part 02.mp3"):
        res = client.post("/api/v1/books/upload", data={"kind": "audiobook", "folder": "Project Hail Mary"}, files={"file": (name, b"ID3" + b"0" * 4000, "audio/mpeg")})
        assert res.status_code == 200, res.text
    folder = client.settings.final_audiobooks_dir / "Project Hail Mary"
    assert sorted(p.name for p in folder.iterdir()) == ["Part 01.mp3", "Part 02.mp3"]


def test_wrong_types_unreadable_books_and_path_tricks_are_rejected(client):
    bad = client.post("/api/v1/books/upload", data={"kind": "book"}, files={"file": ("run.sh", b"#!/bin/sh\n" * 10, "text/plain")})
    assert bad.status_code == 400
    broken = client.post("/api/v1/books/upload", data={"kind": "book"}, files={"file": ("Broken.epub", b"not a zip" * 20, "application/epub+zip")})
    assert broken.status_code == 400
    assert not list(client.settings.final_books_dir.glob("Broken*"))
    audio = client.post("/api/v1/books/upload", data={"kind": "audiobook", "folder": "../../etc"}, files={"file": ("../x.mp3", b"ID3" + b"0" * 4000, "audio/mpeg")})
    assert audio.status_code == 200
    saved = client.settings.final_audiobooks_dir.resolve()
    assert all(saved in p.resolve().parents for p in saved.rglob("*.mp3"))
