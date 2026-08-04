from pathlib import Path
import asyncio
import time

import httpx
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
from app.routers import books, lists, torrents
from app.services import user_lists
from app.services.books import recommendations as book_recommendations
from app.services.torrent.sources import audiobookbay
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


def test_authenticated_audiobook_search_job_is_owned_and_pollable(app):
    torrents._SEARCH_JOBS.clear()
    torrents._SEARCH_JOB_CREATES.clear()
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "jellyfin_id": "user-a", "role": "user"}
    client = TestClient(app)
    res = client.post("/api/v1/torrents/search-jobs", json={
        "q": "dune", "source": "audiobookbay", "category": "audiobooks", "page": 1,
        "correlation_id": "ios-test-1234",
    })
    assert res.status_code == 200, res.text
    job_id = res.json()["job_id"]
    assert res.json()["correlation_id"] == "ios-test-1234"
    poll = client.get(f"/api/v1/torrents/search-jobs/{job_id}")
    assert poll.status_code == 200, poll.text
    assert poll.json()["status"] in {"pending", "done"}
    assert "expires_in" in poll.json()
    assert poll.json()["correlation_id"] == "ios-test-1234"

    app.dependency_overrides[require_auth] = lambda: {"sub": "tester2", "jellyfin_id": "user-b", "role": "user"}
    denied = client.get(f"/api/v1/torrents/search-jobs/{job_id}")
    assert denied.status_code == 403


def test_search_job_snapshot_store_allows_poll_after_memory_loss(app, monkeypatch, tmp_path):
    torrents._SEARCH_JOBS.clear()
    torrents._SEARCH_JOB_CREATES.clear()
    monkeypatch.setattr(torrents, "get_settings", lambda: type("S", (), {"search_jobs_dir": tmp_path / "jobs"})())
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "jellyfin_id": "user-a", "role": "user"}
    client = TestClient(app)
    res = client.post("/api/v1/torrents/search-jobs", json={"q": "dune", "source": "audiobookbay", "category": "audiobooks"})
    assert res.status_code == 200, res.text
    job_id = res.json()["job_id"]
    assert (tmp_path / "jobs" / f"{job_id}.json").exists()
    torrents._SEARCH_JOBS.clear()
    poll = client.get(f"/api/v1/torrents/search-jobs/{job_id}")
    assert poll.status_code == 200, poll.text
    assert poll.json()["status"] in {"pending", "done"}


def test_search_job_limits_per_user(app):
    torrents._SEARCH_JOBS.clear()
    torrents._SEARCH_JOB_CREATES.clear()
    owner = "user-a"
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "jellyfin_id": owner, "role": "user"}
    now = time.time()
    for idx in range(torrents._JOB_MAX_PER_USER):
        torrents._SEARCH_JOBS[f"job{idx}"] = {"status": "pending", "owner": owner, "created": now}
    res = TestClient(app).post("/api/v1/torrents/search-jobs", json={"q": "dune", "source": "audiobookbay"})
    assert res.status_code == 429

    torrents._SEARCH_JOBS.clear()
    torrents._SEARCH_JOB_CREATES[owner] = [now] * torrents._JOB_CREATE_MAX
    res = TestClient(app).post("/api/v1/torrents/search-jobs", json={"q": "dune", "source": "audiobookbay"})
    assert res.status_code == 429


def test_explicit_audiobook_provider_failure_is_not_empty_results(app, monkeypatch):
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}
    monkeypatch.setattr(torrents, "get_source", lambda name: FailingAudiobookSource() if name == "audiobookbay" else None)
    res = TestClient(app).get("/api/v1/torrents/search?q=dune&source=audiobookbay&category=audiobooks&page=1")
    assert res.status_code == 502
    assert "audiobookbay search failed" in res.json()["detail"]


def test_audiobookbay_search_url_normalises_uppercase_query():
    urls = audiobookbay._search_urls("https://audiobookbay.lu", "Fourth wing", 1)
    assert "s=fourth+wing" in urls[0]
    assert "Fourth+wing" not in urls[0]


def test_audiobookbay_filters_two_word_queries_by_both_words():
    posts = [
        ("https://audiobookbay.lu/abss/the-fourth-daughter/", "The Fourth Daughter"),
        ("https://audiobookbay.lu/abss/fourth-wing/", "Fourth Wing - Rebecca Yarros"),
    ]
    assert audiobookbay._filter_posts_for_query(posts, "fourth wing") == [posts[1]]


def test_audiobookbay_uses_fast_direct_path_before_proxy_and_bounds_timeout():
    source = (repo_root() / "backend/app/services/torrent/sources/audiobookbay.py").read_text()
    assert "proxies = [None]" in source
    assert "proxies.append(_TOR_PROXY)" in source
    assert "_SEARCH_CACHE_TTL = 6 * 60 * 60" in source
    assert audiobookbay._DOMAIN_RACE_TIMEOUT <= 20


def test_audiobookbay_extracts_absolute_post_cover_art():
    html = '<html><head><meta property="og:image" content="/covers/dune.jpg"></head></html>'
    assert audiobookbay._extract_cover_url(html, "https://audiobookbay.lu/abss/dune/") == "https://audiobookbay.lu/covers/dune.jpg"


def test_torrent_result_serialises_cover_art():
    item = TorrentResult(
        title="Dune", magnet="magnet:?xt=urn:btih:abc", info_hash="abc", seeders=1, leechers=0,
        size_bytes=42, source="audiobookbay", category="audiobooks", uploader="",
        uploaded_at=None, is_trusted=False, cover_url="https://example.test/dune.jpg",
    )
    assert item.to_dict()["cover_url"] == "https://example.test/dune.jpg"


def test_frontend_audiobook_search_distinguishes_auth_provider_network_and_invalid_response():
    repo = repo_root()
    js = (repo / "frontend/js/views/audiobooks.js").read_text()
    assert "Your session has expired. Please sign in again." in js
    assert "Audiobook search is currently unavailable." in js
    assert "Network error. Check your connection to PiMedia." in js
    assert "Invalid response from PiMedia." in js
    assert "Array.isArray(data.results)" in js


def test_books_audiobook_download_normalises_hash_only_sources():
    root = repo_root()
    js = (root / "frontend/js/views/books.js").read_text()
    html = (root / "frontend/index.html").read_text()

    assert "normalizeAudioSource(item)" in js
    assert "magnet:?xt=urn:btih:${infoHash}" in js
    assert "const firstDownloadable = this.audioResults.find(row => row?.magnet)" in js
    assert "queueAudiobook(audioDownloadSource())" in html
    assert ':disabled="!audioDownloadSource() || audioDownloadBusy()"' in html


def test_desktop_universal_back_button_precedes_brand():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    css = (root / "frontend/css/app.css").read_text()
    cluster = html.split('<div class="migrationBrandCluster">', 1)[1].split("</div>", 1)[0]

    assert cluster.index('class="universalBackBtn"') < cluster.index('class="migrationBrand"')
    assert ".migrationBrandCluster .migrationBrand {\n    order: 2;" in css
    assert ".migrationBrandCluster > .universalBackBtn {\n    order: 1;" in css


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


def test_books_and_audiobooks_recommendation_endpoints_are_authenticated(monkeypatch):
    async def fake_default(kind: str, refresh: bool = False, owner: str = ""):
        return {"sections": [{"id": kind, "title": "Picks", "items": [{"id": "1", "title": "Dune"}]}], "refresh": refresh, "owner": owner}

    async def fake_seeds(kind: str, q: str, limit: int = 8):
        return {"items": [{"id": "seed1", "title": q, "label": q, "author": "Frank Herbert"}]}

    async def fake_seed_recs(kind: str, seed: dict):
        return {"sections": [{"id": "similar", "title": "Similar", "items": [{"id": "2", "title": seed["title"] + " Again"}]}]}

    monkeypatch.setattr(book_recommendations, "default_recommendations", fake_default)
    monkeypatch.setattr(book_recommendations, "seed_search", fake_seeds)
    monkeypatch.setattr(book_recommendations, "seed_recommendations", fake_seed_recs)
    test_app = FastAPI()
    test_app.include_router(books.router, prefix="/api/v1/books")
    client = TestClient(test_app)

    assert client.get("/api/v1/books/recommendations?kind=books").status_code == 401
    test_app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}

    recs = client.get("/api/v1/books/recommendations?kind=audiobooks&refresh=true")
    assert recs.status_code == 200
    assert recs.json()["sections"][0]["id"] == "audiobooks"
    assert recs.json()["refresh"] is True
    assert recs.json()["owner"] == "tester"

    seeds = client.get("/api/v1/books/recommendations/seeds?kind=books&q=dune")
    assert seeds.status_code == 200
    assert seeds.json()["items"][0]["author"] == "Frank Herbert"

    seeded = client.post("/api/v1/books/recommendations/seed", json={"kind": "books", "seed": {"title": "Dune"}})
    assert seeded.status_code == 200
    assert seeded.json()["sections"][0]["items"][0]["title"] == "Dune Again"


def test_empty_book_recommendations_are_not_cached(monkeypatch):
    book_recommendations._CACHE.clear()

    async def empty_subject(*_args, **_kwargs):
        return {"id": "empty", "title": "Empty", "items": []}

    monkeypatch.setattr(book_recommendations, "_subject_items", empty_subject)
    empty = asyncio.run(book_recommendations.default_recommendations("books"))
    assert empty["sections"] == []


def test_book_seed_search_provider_failure_returns_empty_items(monkeypatch):
    async def failing_get_json(*_args, **_kwargs):
        request = httpx.Request("GET", "https://openlibrary.org/search.json")
        response = httpx.Response(500, request=request)
        raise httpx.HTTPStatusError("provider failed", request=request, response=response)

    monkeypatch.setattr(book_recommendations, "_get_json", failing_get_json)
    async def no_google_results(*_args, **_kwargs):
        return []
    monkeypatch.setattr(book_recommendations, "_google_seed_search", no_google_results)
    result = asyncio.run(book_recommendations.seed_search("books", "massive attack"))
    assert result == {"items": []}


def test_book_seed_search_uses_fast_google_fallback(monkeypatch):
    book_recommendations._CACHE.clear()

    async def failing_open_library(*_args, **_kwargs):
        raise TimeoutError("catalogue timeout")

    async def google_results(_query, _limit):
        return [{
            "id": "google-dune",
            "title": "Dune",
            "label": "Dune · Frank Herbert",
            "author": "Frank Herbert",
            "coverUrl": "https://books.google.test/dune.jpg",
        }]

    monkeypatch.setattr(book_recommendations, "_get_json", failing_open_library)
    monkeypatch.setattr(book_recommendations, "_google_seed_search", google_results)

    result = asyncio.run(book_recommendations.seed_search("books", "Dune"))

    assert result["items"][0]["title"] == "Dune"
    assert result["items"][0]["coverUrl"].endswith("dune.jpg")

    async def populated_subject(_kind, subject, title, _reason, limit=8):
        return {"id": subject, "title": title, "items": [{"id": subject, "title": f"{title} Pick"}]}

    monkeypatch.setattr(book_recommendations, "_subject_items", populated_subject)
    populated = asyncio.run(book_recommendations.default_recommendations("books"))
    assert populated["sections"]


def test_frontend_books_and_audiobooks_match_torrent_recommendation_pattern():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    api = (root / "frontend/js/api.js").read_text()
    books_js = (root / "frontend/js/views/books.js").read_text()
    audio_js = (root / "frontend/js/views/audiobooks.js").read_text()

    assert "id=\"bookSearchCard\"" in html
    assert "id=\"audiobookSearchCard\"" in html
    assert html.count("['search','recommendations','lists'].indexOf(section)") >= 3
    assert html.count("<div class=\"segPill\"></div>") >= 3
    assert "bookSeedQuery" in html and "audiobookSeedQuery" in html
    assert "bookRecommendationsLoading" in html and "audiobookRecommendationsLoading" in html
    assert "Search Books" in html and "Search Audiobooks" in html
    assert "bookRecommendations:" in api
    assert "bookRecommendationSeeds:" in api
    assert "bookRecommendationsFromSeed:" in api
    assert "source = 'oceanofpdf'" in books_js
    assert "source = 'all'" in audio_js
    assert "document.getElementById('bookSearchCard')" in books_js
    assert "document.getElementById('audiobookSearchCard')" in audio_js
    assert "torrentSearchJobCreate" in audio_js
    assert "addSearchResultToList(item)" in books_js
    assert "addSearchResultToList(item)" in audio_js
    assert html.count("@click.stop=\"addSearchResultToList(item)\"") >= 2


def test_user_lists_and_goodreads_import_are_per_user(monkeypatch, tmp_path):
    monkeypatch.setattr(user_lists, "get_settings", lambda: type("S", (), {"app_user_data_dir": tmp_path})())
    async def fake_cover(title: str, author: str = "", isbn: str = ""):
        return f"https://books.google.com/books/content?id={abs(hash((title, author, isbn))) % 10000}&printsec=frontcover"
    monkeypatch.setattr(book_recommendations, "find_cover", fake_cover)
    test_app = FastAPI()
    test_app.include_router(lists.router, prefix="/api/v1/lists")
    test_app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "jellyfin_id": "user-a", "role": "user"}
    client = TestClient(test_app)

    created = client.post("/api/v1/lists", json={"kind": "books", "name": "Sci-fi"})
    assert created.status_code == 200, created.text
    list_id = created.json()["list"]["id"]
    added = client.post(f"/api/v1/lists/books/{list_id}/items", json={"item": {"title": "Dune", "author": "Frank Herbert"}})
    assert added.status_code == 200, added.text
    assert added.json()["list"]["items"][0]["title"] == "Dune"
    assert user_lists.list_items("user-a", "books", limit=5)[0]["title"] == "Dune"
    second = client.post("/api/v1/lists", json={"kind": "books", "name": "Next"})
    second_id = second.json()["list"]["id"]
    renamed = client.post(f"/api/v1/lists/books/{second_id}/rename", json={"name": "Read next"})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["list"]["name"] == "Read next"
    moved = client.post(f"/api/v1/lists/books/{list_id}/items/{added.json()['list']['items'][0]['id']}/move", json={"to_list_id": second_id})
    assert moved.status_code == 200, moved.text
    assert moved.json()["list"]["id"] == second_id
    assert moved.json()["list"]["items"][0]["title"] == "Dune"

    csv_bytes = b"Title,Author,Original Publication Year,Bookshelves,ISBN13\nNeuromancer,William Gibson,1984,to-read,9780441569595\n"
    imported = client.post(
        "/api/v1/lists/books/goodreads-import",
        data={"list_name": "Goodreads"},
        files={"file": ("goodreads.csv", csv_bytes, "text/csv")},
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 1
    assert imported.json()["list"]["items"][0]["title"] == "Neuromancer"
    assert imported.json()["list"]["items"][0]["isbn"] == "9780441569595"
    assert "books.google.com" in imported.json()["list"]["items"][0]["coverUrl"]

    test_app.dependency_overrides[require_auth] = lambda: {"sub": "other", "jellyfin_id": "user-b", "role": "user"}
    isolated = client.get("/api/v1/lists?kind=books")
    assert isolated.status_code == 200
    assert isolated.json()["lists"] == []


def test_user_lists_repair_duplicate_legacy_ids_and_create_unique_ids(monkeypatch, tmp_path):
    monkeypatch.setattr(user_lists, "get_settings", lambda: type("S", (), {"app_user_data_dir": tmp_path})())
    duplicate_id = "legacy-same-id"
    user_lists._write("user-a", {"lists": [
        {"id": duplicate_id, "kind": "books", "name": "Reading", "items": [{"id": "a", "title": "Dune"}], "updatedAt": 1},
        {"id": duplicate_id, "kind": "books", "name": "Reading", "items": [{"id": "b", "title": "Foundation"}], "updatedAt": 2},
    ]})

    repaired = user_lists.list_lists("user-a", "books")
    assert len(repaired) == 1
    assert {row["title"] for row in repaired[0]["items"]} == {"Dune", "Foundation"}
    first = user_lists.create_list("user-a", "books", "New list")
    second = user_lists.create_list("user-a", "books", "New list")
    assert first["id"] != second["id"]


def test_book_recommendations_use_saved_lists(monkeypatch, tmp_path):
    book_recommendations._CACHE.clear()
    monkeypatch.setattr(user_lists, "get_settings", lambda: type("S", (), {"app_user_data_dir": tmp_path})())
    created = user_lists.create_list("user-a", "books", "Saved")
    user_lists.add_item("user-a", "books", created["id"], {"title": "Dune", "author": "Frank Herbert"})

    async def fake_get_json(path, params=None, timeout=8.0):
        assert path == "/search.json"
        assert params.get("author") == "Frank Herbert"
        return {"docs": [
            {"key": "/works/OL1W", "title": "Dune", "author_name": ["Frank Herbert"]},
            {"key": "/works/OL2W", "title": "The Dosadi Experiment", "author_name": ["Frank Herbert"], "cover_i": 123},
        ]}

    async def no_subjects(*_args, **_kwargs):
        return {"id": "empty", "title": "Empty", "items": []}

    async def fake_cover(title: str, author: str = "", isbn: str = ""):
        return f"https://covers.example/{title.replace(' ', '-')}.jpg"

    monkeypatch.setattr(book_recommendations, "_get_json", fake_get_json)
    monkeypatch.setattr(book_recommendations, "_subject_items", no_subjects)
    monkeypatch.setattr(book_recommendations, "find_cover", fake_cover)

    payload = asyncio.run(book_recommendations.default_recommendations("books", refresh=True, owner="user-a"))
    assert payload["sections"][0]["title"] == "Based on Your Lists"
    assert payload["sections"][0]["items"][0]["title"] == "The Dosadi Experiment"
    assert payload["sections"][0]["items"][0]["coverUrl"].startswith("https://covers.openlibrary.org/")


def test_frontend_lists_tabs_goodreads_and_cover_fallbacks_exist():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    css = (root / "frontend/css/app.css").read_text()
    api = (root / "frontend/js/api.js").read_text()
    torrents_js = (root / "frontend/js/views/torrents.js").read_text()
    books_js = (root / "frontend/js/views/books.js").read_text()
    audio_js = (root / "frontend/js/views/audiobooks.js").read_text()
    music_js = (root / "frontend/js/views/music.js").read_text()
    files_js = (root / "frontend/js/views/files.js").read_text()
    palette_js = (root / "frontend/js/palette.js").read_text()
    app_js = (root / "frontend/js/app.js").read_text()
    book_recs = (root / "backend/app/services/books/recommendations.py").read_text()

    assert "['search','recommendations','lists'].indexOf(section)" in html
    assert html.count("Add to List") >= 3
    assert "Import Goodreads" in html and "goodreadsFile" in books_js
    assert "has-file" in html and "goodreadsFileInput" in html and "goodreadsFileName = ''" in books_js
    assert "userLists:" in api and "goodreadsImport:" in api and "userListMove:" in api and "userListRename:" in api
    assert "PiMedia · Books" in html
    assert '@click="selectListBook(item)"' in html
    assert "renameSelectedList()" in html and "Remove from list" in html
    assert "Move to…" in html and "Delete?" in html and "@dragstart" in html and "@drop.prevent" in html
    assert "Add to List</button>\n                      <button class=\"btn primary\" @click=\"searchRecommendation(item)\"" in html
    assert "createDefaultList" in torrents_js and "createDefaultList" in books_js and "createDefaultList" in audio_js
    assert "return this.koboDevices().length > 0;" in books_js
    assert "return this.kindleAccounts().length > 0;" in books_js
    assert "pimedia:ereaders-changed" in books_js
    assert "pimedia:smart-search" in palette_js
    assert "Search ${item.label} for" in palette_js and "target: 'audiobooks'" in palette_js
    assert "helperCoach" in html and "focusHelperTarget" in app_js
    assert "handleSmartSearch" in torrents_js and "handleSmartSearch" in books_js and "handleSmartSearch" in audio_js
    assert "handleSmartSearch" in music_js and "handleSmartSearch" in files_js
    assert ".torrentRecPoster.is-empty" in css
    assert ".csvDropZone.compact.has-file" in css
    assert "COVER_ENRICH_LIMIT = 4" in book_recs
    assert "Based on Your Lists" in book_recs
    assert "owner=user_lists.owner_key(claims)" in (root / "backend/app/routers/books.py").read_text()
    assert "default=false" in (root / "backend/app/services/books/recommendations.py").read_text()
    assert "GOOGLE_BOOKS" in (root / "backend/app/services/books/recommendations.py").read_text()
    assert "cover-test" in (root / "backend/app/routers/books.py").read_text()
