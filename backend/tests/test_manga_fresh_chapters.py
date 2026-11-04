"""Home → Manga "Fresh chapters" shelf (2026-11-04).

The shelf used to list only unread updates under an "Updated today" heading,
so a caught-up library showed the heading over nothing. The library now
reports when the current latest chapter was first seen (latest_found_at), and
the shelf falls back to unread and then latest chapters with an empty state.
"""
from pathlib import Path

from app.services.manga import store

ROOT = Path(__file__).resolve().parents[2]


def test_latest_found_at_is_when_the_current_latest_chapter_first_appeared(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "_db_path", lambda: tmp_path / "manga.sqlite3")
    item = store.add_library_item("alice", {"source": "mangakatana", "source_id": "s1", "title": "Series", "latest_chapter": "10"})
    now = {"t": 1000}
    monkeypatch.setattr(store.time, "time", lambda: now["t"])

    for t, latest in [(1000, "10"), (2000, "11"), (3000, "11")]:
        now["t"] = t
        store.record_check("alice", item["id"], "mangakatana", "s1", {"latest_chapter": latest}, True)
    store.update_library_latest("alice", item["id"], {"latest_chapter": "11"})

    row = next(row for row in store.list_library("alice") if row["id"] == item["id"])
    assert row["latest_chapter"] == "11"
    assert row["latest_found_at"] == 2000


def test_latest_found_at_is_empty_without_checks(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "_db_path", lambda: tmp_path / "manga.sqlite3")
    store.add_library_item("bob", {"source": "mangakatana", "source_id": "s2", "title": "Other", "latest_chapter": "3"})
    (row,) = store.list_library("bob")
    assert row["latest_found_at"] is None


def test_fresh_shelf_never_renders_an_empty_heading():
    html = (ROOT / "frontend" / "index.html").read_text()
    js = (ROOT / "frontend" / "js" / "views" / "manga-cinema.js").read_text()
    assert 'x-text="mangaFreshShelf().title"' in html
    assert "mangaDesktopFreshEmpty" in html
    assert "mangaFreshShelf()" in js and "latest_found_at" in js


def test_watch_search_page_has_a_back_button():
    html = (ROOT / "frontend" / "index.html").read_text()
    js = (ROOT / "frontend" / "js" / "views" / "torrents.js").read_text()
    assert 'class="pmBackButton" type="button" @click="torrentDesktopBack()"' in html
    assert "torrentDesktopBack()" in js and "_torrentDesktopPrevSection" in js


def test_players_offer_airplay_cast_and_media_session():
    html = (ROOT / "frontend" / "index.html").read_text()
    watch = (ROOT / "frontend" / "js" / "views" / "watch.js").read_text()
    remote = (ROOT / "frontend" / "js" / "remote-playback.js").read_text()
    assert 'id="pmPlayerVideo" playsinline preload="auto" x-webkit-airplay="allow"' in html
    assert "$store.remote.prompt('video')" in html and "$store.remote.prompt('music')" in html
    assert "webkitShowPlaybackTargetPicker" in remote and "remote.prompt" in remote
    assert "_syncMediaSession()" in watch and "_clearMediaSession()" in watch
