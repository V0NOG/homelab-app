import asyncio
from pathlib import Path

import pytest

from app.routers import manga as manga_router
from app.services.media import navidrome


@pytest.mark.asyncio
async def test_navidrome_preview_and_full_library_share_one_catalog_scan(monkeypatch):
    navidrome._SONG_CACHE.clear()
    navidrome._SONG_INFLIGHT.clear()
    calls = []

    async def fake_search(limit, user=None, password=None):
        calls.append(limit)
        return [
            {"id": f"song-{index}", "title": f"Song {index}", "artist": "Artist", "album": "Album"}
            for index in range(limit)
        ]

    monkeypatch.setattr(navidrome, "_songs_from_search", fake_search)
    preview, full = await asyncio.gather(
        navidrome.songs(2, user="mobile-test"),
        navidrome.songs(4, user="mobile-test"),
    )

    assert len(preview["items"]) == 2
    assert len(full["items"]) == 4
    assert calls == [5000]


@pytest.mark.asyncio
async def test_navidrome_cold_preview_uses_one_small_random_request_before_full_library(monkeypatch):
    navidrome._SONG_CACHE.clear()
    navidrome._SONG_INFLIGHT.clear()
    random_calls = []
    search_calls = []

    async def fake_random(size, user=None, password=None):
        random_calls.append((size, user))
        return [
            {"id": f"preview-{index}", "title": f"Preview {index}", "artist": "Artist"}
            for index in range(size)
        ]

    async def fake_search(limit, user=None, password=None):
        search_calls.append(limit)
        return [
            {"id": f"song-{index}", "title": f"Song {index}", "artist": "Artist"}
            for index in range(12)
        ]

    monkeypatch.setattr(navidrome, "random_songs", fake_random)
    monkeypatch.setattr(navidrome, "_songs_from_search", fake_search)

    preview = await navidrome.songs(3, user="mobile-test")
    full = await navidrome.songs(10, user="mobile-test")

    assert preview["source"] == "random-preview"
    assert [row["id"] for row in preview["items"]] == ["preview-0", "preview-1", "preview-2"]
    assert random_calls == [(3, "mobile-test")]
    assert search_calls == [5000]
    assert len(full["items"]) == 10


def test_navidrome_stream_and_player_prebuffer_avoid_transcode_and_duplicate_audio():
    root = Path(__file__).resolve().parents[2]
    nav = (root / "backend/app/services/media/navidrome.py").read_text()
    player = (root / "frontend/js/app.js").read_text()

    assert '"format": "raw"' in nav
    assert '"estimateContentLength": "true"' in nav
    # The prepared audio plays on the original element.
    assert "URL.createObjectURL(prepared)" in player
    assert "this._nextPreload = new Audio" not in player


@pytest.mark.asyncio
async def test_manga_image_proxy_reuses_warm_memory_and_disk_cache(monkeypatch, tmp_path):
    manga_router._IMAGE_CACHE.clear()
    manga_router._IMAGE_CACHE_BYTES = 0
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(manga_router, "get_settings", lambda: settings)
    calls = []

    class FakeResponse:
        content = b"fake-image"
        headers = {"content-type": "image/jpeg"}

        def raise_for_status(self):
            return None

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, url, **_kwargs):
            calls.append(url)
            return FakeResponse()

    async def public(_url):
        return True

    monkeypatch.setattr(manga_router.httpx, "AsyncClient", FakeClient)
    monkeypatch.setattr(manga_router, "_host_is_public", public)
    url = "https://meo.comick.pictures/test-cover.jpg"
    first = await manga_router.manga_image_proxy(url)
    second = await manga_router.manga_image_proxy(url)

    assert first.headers["x-pimedia-image-cache"] == "MISS"
    assert second.headers["x-pimedia-image-cache"] == "HIT"
    assert calls == [url]

    manga_router._IMAGE_CACHE.clear()
    manga_router._IMAGE_CACHE_BYTES = 0
    persisted = await manga_router.manga_image_proxy(url)
    assert persisted.headers["x-pimedia-image-cache"] == "DISK"
    assert calls == [url]


def test_mobile_media_startup_and_manga_mock_regressions():
    root = Path(__file__).resolve().parents[2]
    music = (root / "frontend/js/views/music-cinema.js").read_text()
    api = (root / "frontend/js/api.js").read_text()
    manga = (root / "frontend/js/views/manga-cinema.js").read_text()
    html = (root / "frontend/index.html").read_text()

    assert "API.naviSongs(160, refresh)" in music
    assert "{ priority: 'high' }" in api
    assert "items: (items || []).slice(0, 400)" in music
    assert "navidromeMatch" in music and "API.naviCoverUrl(decodeURIComponent" in music
    assert "this.hydrateArtwork(this.recommendationItems().slice(0, 12))" in music
    assert "this.dedupeLibrary([...navItems, ...this.libraryItems])" in music
    assert "const navSongs = await navRequest" in music
    assert "this.libraryLoading = false;" in music
    assert "maxActive = window.matchMedia?.('(max-width: 760px)')?.matches ? 2 : 3" in music
    assert "trustedArtwork" in music
    assert "musicRecommendations: (options = {}) => { refreshImageCookie();" in api
    assert "return get('/api/v1/music/recommendations', { timeoutMs: 10000, ...options })" in api
    assert "mobile ? 12 : 24" in manga
    assert "fastPriority = ['asurascans', 'mgeko', 'mangakatana']" in manga
    assert "recommendations.slice(0,6)" in html


def test_shared_page_cache_and_artwork_streaming_do_not_block_first_paint():
    root = Path(__file__).resolve().parents[2]
    api = (root / "frontend/js/api.js").read_text()
    worker = (root / "frontend/sw.js").read_text()
    music = (root / "frontend/js/views/music-cinema.js").read_text()

    assert "const _inflight = new Map()" in api
    assert "pimedia_api_cache_v3:" in api
    assert "staleMs: 86400000, persistent: true" in api
    assert "if (_inflight.has(key)) return _inflight.get(key)" in api
    assert "API.cacheIdentity?.()" in music
    assert "network?.response" in worker
    assert "network.cacheCopy" in worker
    assert "await refreshArtwork(cache, request)" in worker


def test_torrent_search_dropdown_is_input_owned_and_manual_query_removes_year():
    root = Path(__file__).resolve().parents[2]
    html = (root / "frontend/index.html").read_text()
    view = (root / "frontend/js/views/torrents.js").read_text()

    assert "focusTorrentSeedSearch('desktop-top')" in html
    assert "scheduleTorrentSeedSearch('desktop-top')" in html
    assert "torrentDesktopSubmitSearch('desktop-top')" in html
    assert "torrentSeedSearchOwner==='desktop-top'" in html
    assert "torrentManualQueryWithoutYear" in view
    assert "torrentSeedResultsQuery === value" in view
    assert "requestSeq !== this._torrentSeedRequestSeq" in view
    assert ".replace(/(?:^|\\s)[(\\[]?(?:19|20)\\d{2}[)\\]]?(?=\\s|$)/g, ' ')" in view


@pytest.mark.asyncio
async def test_navidrome_scan_makes_new_downloads_visible_in_song_catalog(monkeypatch):
    navidrome._SONG_CACHE.clear()
    navidrome._SONG_INFLIGHT.clear()
    monkeypatch.setattr(navidrome, "_CATALOG_DIRTY_UNTIL", 0.0)
    library = [{"id": "old", "title": "Old song", "artist": "A", "album": "B"}]

    async def fake_search(limit, user=None, password=None):
        return list(library)

    async def fake_get(path, params=None, user=None, password=None):
        return {"status": "ok"}

    monkeypatch.setattr(navidrome, "_songs_from_search", fake_search)
    monkeypatch.setattr(navidrome, "_get", fake_get)

    first = await navidrome.songs(1000, user="u")
    assert [row["id"] for row in first["items"]] == ["old"]

    # A music request finishes and asks Navidrome to scan.
    library.append({"id": "new", "title": "Risingson", "artist": "Massive Attack", "album": "Mezzanine"})
    assert await navidrome.start_scan() is True

    after = await navidrome.songs(1000, user="u")
    assert {row["id"] for row in after["items"]} == {"old", "new"}
    assert not after.get("cached")


def test_player_retries_a_dropped_song_before_skipping():
    root = Path(__file__).resolve().parents[2] / "frontend" / "js"
    app = (root / "app.js").read_text()
    api = (root / "api.js").read_text()
    assert "_retryCurrent()" in app
    assert "if (this._retryCurrent()) return;" in app
    assert "API.refreshStreamCookies?.()" in app
    assert "refreshStreamCookies:" in api
    assert "Max-Age=3600; SameSite=Lax; Path=/api/v1/navidrome/tracks" not in api
