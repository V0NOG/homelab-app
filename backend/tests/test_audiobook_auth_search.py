from pathlib import Path

import pytest

def repo_root() -> Path:
    """Find the project root in both local and deployed layouts."""
    current = Path(__file__).resolve()

    for parent in current.parents:
        # Local layout: homelab/backend/app + homelab/frontend
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent

        # PiMedia layout: homelab-app/app + homelab-app/frontend
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent

    raise RuntimeError(f"Could not locate project root from {current}")


from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.deps import require_auth
from app.routers import torrents
from app.services.torrent.sources.base import TorrentResult


class FakeAudiobookSource:
    categories = {"audiobooks": "Audiobooks"}

    async def search(self, query: str, category: str = "all", page: int = 1):
        return [
            TorrentResult(
                title=f"{query} Audiobook",
                magnet="magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
                info_hash="0123456789abcdef0123456789abcdef01234567",
                seeders=12,
                leechers=1,
                size_bytes=123456,
                source="audiobookbay",
                category=category,
                uploader="AudioBookBay",
                uploaded_at=None,
                is_trusted=True,
            )
        ]


class FailingAudiobookSource:
    categories = {"audiobooks": "Audiobooks"}

    async def search(self, query: str, category: str = "all", page: int = 1):
        raise RuntimeError("provider blocked")


@pytest.fixture
def app(monkeypatch):
    test_app = FastAPI()
    test_app.include_router(torrents.router, prefix="/api/v1/torrents")
    monkeypatch.setattr(torrents, "get_source", lambda name: FakeAudiobookSource() if name == "audiobookbay" else None)
    return test_app


def test_unauthenticated_audiobook_search_returns_deliberate_401(app):
    res = TestClient(app).get("/api/v1/torrents/search?q=dune&source=audiobookbay&category=audiobooks&page=1")
    assert res.status_code == 401
    assert res.json()["detail"] in {"Not authenticated", "Invalid or expired token"}


def test_authenticated_audiobook_search_reaches_provider(app):
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}
    res = TestClient(app).get("/api/v1/torrents/search?q=dune&source=audiobookbay&category=audiobooks&page=1")
    assert res.status_code == 200
    body = res.json()
    assert body["mode"] == "source"
    assert body["sources"] == ["audiobookbay"]
    assert body["results"][0]["title"] == "dune Audiobook"


def test_explicit_audiobook_provider_failure_is_not_empty_results(app, monkeypatch):
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}
    monkeypatch.setattr(torrents, "get_source", lambda name: FailingAudiobookSource() if name == "audiobookbay" else None)
    res = TestClient(app).get("/api/v1/torrents/search?q=dune&source=audiobookbay&category=audiobooks&page=1")
    assert res.status_code == 502
    assert "audiobookbay search failed" in res.json()["detail"]


def test_frontend_audiobook_search_distinguishes_auth_provider_network_and_invalid_response():
    repo = repo_root()
    js = (repo / "frontend/js/views/audiobooks.js").read_text()
    assert "Your session has expired. Please sign in again." in js
    assert "Audiobook search is currently unavailable." in js
    assert "Network error. Check your connection to PiMedia." in js
    assert "Invalid response from PiMedia." in js
    assert "Array.isArray(data.results)" in js


def test_frontend_api_uses_current_origin_and_no_built_in_token_secret():
    repo = repo_root()
    api = (repo / "frontend/js/api.js").read_text()
    assert "http://localhost" not in api
    assert "http://127.0.0.1" not in api
    assert "pimedia.local" not in api
    assert "Bearer <" not in api
    assert "JWT_SECRET" not in api
    assert "localStorage.getItem('hl_token')" in api
    assert "logout('expired')" in api


def test_frontend_login_timeout_network_errors_and_loading_cleanup():
    repo = repo_root()
    api = (repo / "frontend/js/api.js").read_text()
    html = (repo / "frontend/index.html").read_text()
    assert "AbortController" in api
    assert "timeoutMs: 15000" in api
    assert "code: 'TIMEOUT'" in api
    assert "code: 'NETWORK_ERROR'" in api
    assert "if(this.loading||!this.u||!this.p)return;" in html
    assert "finally{ this.loading=false; }" in html
    assert "Incorrect username or password." in html
