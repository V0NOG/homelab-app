import asyncio
from types import SimpleNamespace

import pytest

from app.routers import download_covers as dc


def test_parse_release_names():
    assert dc.parse_release("The.Matrix.1999.1080p.BluRay.x264-GRP") == ("The Matrix", 1999)
    title, year = dc.parse_release("Phineas and Ferb S01-S04 Complete 720p WEB-DL")
    assert title.startswith("Phineas and Ferb") and year is None


def test_sharp_poster_and_allowlist():
    assert dc._safe_poster("https://image.tmdb.org/t/p/w185/abc.jpg") == "https://image.tmdb.org/t/p/w500/abc.jpg"
    assert dc._safe_poster("https://evil.example.com/a.jpg") == ""
    assert dc._safe_poster("data:image/png;base64,xx") == ""


def test_youtube_id():
    assert dc.youtube_id("https://www.youtube.com/watch?v=WOulajdCHBk") == "WOulajdCHBk"
    assert dc.youtube_id("https://youtu.be/WOulajdCHBk?t=3") == "WOulajdCHBk"
    assert dc.youtube_id("") == ""


@pytest.fixture
def queue(monkeypatch, tmp_path):
    q = {}
    monkeypatch.setattr(dc.dl_queue, "_queue", q)
    monkeypatch.setattr(dc.dl_queue, "_history", {})
    monkeypatch.setattr(dc, "_inflight", {})
    monkeypatch.setattr(dc, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    monkeypatch.setattr(dc, "_memo", {})
    monkeypatch.setattr(dc, "_memo_loaded", True)
    return q


def test_torrent_with_saved_poster_is_served_from_pimedia(queue, monkeypatch):
    queue["a"] = {"category": "movies", "title": "Dune.2021.2160p", "media_cover_url": "https://image.tmdb.org/t/p/w342/d.jpg"}
    seen = []

    async def fetch(url):
        seen.append(url)
        return (b"\xff\xd8poster", "image/jpeg")

    monkeypatch.setattr(dc, "_fetch_img", fetch)
    resp = asyncio.run(dc._torrent_cover("a"))
    assert resp.status_code == 200 and resp.body == b"\xff\xd8poster"
    assert seen == ["https://image.tmdb.org/t/p/w500/d.jpg"]


def test_torrent_without_poster_looks_up_tmdb_once(queue, monkeypatch):
    queue["b"] = {"category": "tv", "title": "Mobland.S01E03.1080p.WEB-DL", "requested_season": 1}
    calls = []

    async def poster(title, year, kind):
        calls.append((title, year, kind))
        return "https://image.tmdb.org/t/p/w500/m.jpg"

    async def fetch(url):
        return (b"img", "image/jpeg")

    monkeypatch.setattr(dc, "_tmdb_poster", poster)
    monkeypatch.setattr(dc, "_fetch_img", fetch)
    monkeypatch.setattr(dc, "_save_memo", lambda: None)
    assert asyncio.run(dc._torrent_cover("b")).status_code == 200
    assert asyncio.run(dc._torrent_cover("b")).status_code == 200
    assert calls == [("Mobland", None, "tv")]


def test_anime_poster_timeout_cannot_cache_a_missing_image(queue, monkeypatch):
    queue["anime"] = {"category": "anime", "media_cover_url": "https://image.tmdb.org/t/p/w342/anime.jpg"}
    attempts = []
    monkeypatch.setattr(dc, "_LOOKUP_WAIT", .01)

    async def run():
        downloaded = asyncio.Event()

        async def fetch(url):
            attempts.append(url)
            await downloaded.wait()
            return b"anime", "image/jpeg"

        monkeypatch.setattr(dc, "_fetch_img", fetch)
        first = await dc._torrent_cover("anime")
        assert first.status_code == 404
        assert first.headers["cache-control"] == "no-store"
        downloaded.set()
        second = await dc._torrent_cover("anime")
        assert second.status_code == 200 and second.body == b"anime"

    asyncio.run(run())
    assert attempts == ["https://image.tmdb.org/t/p/w500/anime.jpg"]


def test_archived_anime_can_use_its_saved_poster(queue, monkeypatch):
    dc.dl_queue._history["archived"] = {"category": "anime", "media_cover_url": "https://image.tmdb.org/t/p/w500/arc.jpg"}

    async def fetch(url):
        return b"archive", "image/jpeg"

    monkeypatch.setattr(dc, "_fetch_img", fetch)
    response = asyncio.run(dc._torrent_cover("archived"))
    assert response.status_code == 200 and response.body == b"archive"


def test_book_torrent_redirects_to_catalog_cover(queue):
    queue["c"] = {"category": "audiobooks", "title": "x", "media_title": "Project Hail Mary", "media_author": "Andy Weir"}
    resp = asyncio.run(dc._torrent_cover("c"))
    assert resp.status_code == 307
    assert resp.headers["location"].startswith("/api/v1/books/catalog-cover?title=Project+Hail+Mary")
    assert "kind=audiobook" in resp.headers["location"]


def test_unknown_item_is_a_quick_404(queue):
    assert asyncio.run(dc._torrent_cover("nope")).status_code == 404


def test_finished_music_cover_uses_owned_import(monkeypatch, tmp_path):
    from mutagen.id3 import APIC, ID3

    from app.routers import music

    track = tmp_path / "Song.mp3"
    jpeg = b"\xff\xd8\xfffixture"
    tags = ID3()
    tags.add(APIC(mime="image/jpeg", type=3, data=jpeg))
    tags.save(track)
    monkeypatch.setattr(music, "_preview_safe_roots", lambda: [tmp_path])
    monkeypatch.setattr(music.personal_library, "enabled", lambda: True)
    monkeypatch.setattr(music.mq, "read_status", lambda _: {"nav_user": "owner", "imported_paths": [str(track)]})
    assert dc._request_music_cover("finished", {"sub": "owner"}) == (jpeg, "image/jpeg")
    assert dc._request_music_cover("finished", {"sub": "someone-else"}) is None
