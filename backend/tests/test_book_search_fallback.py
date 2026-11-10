from pathlib import Path
from types import SimpleNamespace
import zipfile

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.deps import require_auth
from app.routers import books
from app.services.books import gutenberg, oceanofpdf


def repo_root() -> Path:
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
    raise RuntimeError("Could not locate project root")


def test_ocean_search_relaxes_title_by_author_queries():
    assert oceanofpdf._query_variants("Crime and Punishment by Fyodor Dostoevsky") == [
        "Crime and Punishment by Fyodor Dostoevsky",
        "Crime and Punishment Fyodor Dostoevsky",
        "Crime and Punishment",
    ]


def test_gutenberg_search_parser_returns_direct_epub():
    html = """
    <ul>
      <li class="booklink"><a class="link" href="/ebooks/2554">
        <span class="title">Crime and Punishment</span>
        <span class="subtitle">Fyodor Dostoyevsky</span>
      </a></li>
    </ul>
    """
    rows = gutenberg._parse_search(html, 10)
    assert len(rows) == 1
    assert rows[0].title == "Crime and Punishment"
    assert rows[0].author == "Fyodor Dostoyevsky"
    assert rows[0].source == "gutenberg"
    assert rows[0].download_url == "https://www.gutenberg.org/ebooks/2554.epub3.images"
    assert gutenberg.valid_download_url(rows[0].download_url) is True
    assert gutenberg.valid_download_url("https://example.com/ebooks/2554.epub3.images") is False


def test_books_search_uses_gutenberg_when_ocean_is_challenged(monkeypatch):
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    app.dependency_overrides[require_auth] = lambda: {"sub": "reader", "role": "user"}

    async def fake_ocean(query, limit=25):
        return {
            "items": [],
            "state": "challenge",
            "message": "OceanofPDF needs browser verification.",
            "queries": [query],
        }

    async def fake_gutenberg(query, limit=10):
        assert query == "Crime and Punishment by Fyodor Dostoevsky"
        return [gutenberg.BookResult(
            id="gutenberg:2554",
            title="Crime and Punishment",
            author="Fyodor Dostoyevsky",
            year="",
            language="English",
            size_bytes=0,
            extension="epub",
            download_url="https://www.gutenberg.org/ebooks/2554.epub3.images",
            source_url="https://www.gutenberg.org/ebooks/2554",
        )]

    monkeypatch.setattr(books.oceanofpdf, "search_with_status", fake_ocean)
    monkeypatch.setattr(books.oceanofpdf, "session_status", lambda: {"configured": False})
    monkeypatch.setattr(books.gutenberg, "search", fake_gutenberg)

    response = TestClient(app).get(
        "/api/v1/books/search",
        params={"q": "Crime and Punishment by Fyodor Dostoevsky", "source": "oceanofpdf"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 1
    assert body["results"][0]["source"] == "gutenberg"
    assert body["provider"]["state"] == "challenge"
    assert body["provider"]["fallback"] == "gutenberg"
    assert "Project Gutenberg" in body["message"]


def test_books_search_rejects_unrelated_gutenberg_fuzzy_result(monkeypatch):
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    app.dependency_overrides[require_auth] = lambda: {"sub": "reader", "role": "user"}

    async def fake_ocean(query, limit=25):
        return {"items": [], "state": "challenge", "message": "Primary unavailable", "queries": [query]}

    async def fake_gutenberg(query, limit=10):
        return [gutenberg.BookResult(
            id="gutenberg:69202", title="The cost of wings, and other stories",
            author="Richard Dehan", year="2023", language="English", size_bytes=0,
            extension="epub", download_url="https://www.gutenberg.org/ebooks/69202.epub3.images",
        )]

    monkeypatch.setattr(books.oceanofpdf, "search_with_status", fake_ocean)
    monkeypatch.setattr(books.oceanofpdf, "session_status", lambda: {"configured": False})
    monkeypatch.setattr(books.gutenberg, "search", fake_gutenberg)
    response = TestClient(app).get("/api/v1/books/search", params={"q": "Fourth Wing Rebecca Yarros"})
    assert response.status_code == 200
    assert response.json()["results"] == []
    assert response.json()["provider"]["fallback"] == ""


def test_gutenberg_result_downloads_into_books_library(monkeypatch, tmp_path):
    library = tmp_path / "Books"
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    app.dependency_overrides[require_auth] = lambda: {"sub": "reader", "role": "user"}
    monkeypatch.setattr(books, "get_settings", lambda: SimpleNamespace(final_books_dir=library))

    async def fake_download(url, dest, max_bytes):
        assert url == "https://www.gutenberg.org/ebooks/2554.epub3.images"
        with zipfile.ZipFile(dest, "w") as archive:
            archive.writestr("META-INF/container.xml", "<container/>")
            archive.writestr("OEBPS/content.opf", "<package/>")
            archive.writestr("OEBPS/chapter.xhtml", "<html><body>Readable</body></html>")
        return dest.stat().st_size, dest.name

    monkeypatch.setattr(books.gutenberg, "download_to", fake_download)
    response = TestClient(app).post("/api/v1/books/download", json={
        "source": "gutenberg",
        "title": "Crime and Punishment",
        "extension": "epub",
        "download_url": "https://www.gutenberg.org/ebooks/2554.epub3.images",
    })
    assert response.status_code == 200, response.text
    assert response.json()["filename"] == "Crime and Punishment.epub"
    assert (library / "Crime and Punishment.epub").read_bytes().startswith(b"PK")


def test_direct_book_download_rejects_epub_without_readable_pages(monkeypatch, tmp_path):
    library = tmp_path / "Books"
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    app.dependency_overrides[require_auth] = lambda: {"sub": "reader", "role": "user"}
    monkeypatch.setattr(books, "get_settings", lambda: SimpleNamespace(final_books_dir=library))

    async def fake_download(_url, dest, _max_bytes):
        with zipfile.ZipFile(dest, "w") as archive:
            archive.writestr("META-INF/container.xml", "<container/>")
            archive.writestr("OEBPS/content.opf", "<package/>")
        return dest.stat().st_size, dest.name

    monkeypatch.setattr(books.gutenberg, "download_to", fake_download)
    response = TestClient(app).post("/api/v1/books/download", json={
        "source": "gutenberg",
        "title": "Broken Book",
        "download_url": "https://www.gutenberg.org/ebooks/2554.epub3.images",
    })
    assert response.status_code == 502
    assert "no readable pages" in response.text.lower()
    assert not (library / "Broken Book.epub").exists()


def test_frontend_accepts_gutenberg_as_a_direct_book_source():
    root = repo_root()
    js = (root / "frontend/js/views/books.js").read_text()
    assert "['oceanofpdf', 'gutenberg'].includes" in js
    assert "_src: r.source || this.source" in js
    assert "gutenberg: 'Project Gutenberg'" in js


def test_ocean_download_returns_actionable_cooldown(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(books.router, prefix='/api/v1/books')
    app.dependency_overrides[require_auth] = lambda: {'sub': 'reader', 'role': 'user'}
    monkeypatch.setattr(books, 'get_settings', lambda: SimpleNamespace(final_books_dir=tmp_path))
    async def blocked(*args):
        raise oceanofpdf.DownloadError('OceanofPDF is cooling down. Try again in 60 seconds.',
                                      code='provider_cooldown', retry_after=60, status_code=503)
    monkeypatch.setattr(books.oceanofpdf, 'download_to', blocked)
    result = TestClient(app).post('/api/v1/books/download', json={
        'source': 'oceanofpdf', 'title': 'Book', 'extension': 'epub',
        'download_url': 'https://oceanofpdf.com/authors/author/book/',
    })
    assert result.status_code == 503
    assert result.headers['Retry-After'] == '60'
    assert result.json()['code'] == 'provider_cooldown'
    assert '60 seconds' in result.json()['detail']
    assert not list(tmp_path.glob('*.part'))
