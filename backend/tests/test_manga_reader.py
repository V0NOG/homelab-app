from pathlib import Path

from app.services.manga import store


ROOT = Path(__file__).resolve().parents[2]


def test_record_read_updates_page_without_duplicate_history_rows(tmp_path, monkeypatch):
    database = tmp_path / "manga.sqlite3"
    monkeypatch.setattr(store, "_db_path", lambda: database)
    monkeypatch.setattr(store.time, "time", lambda: 1_700_000_000)
    series = {
        "source": "mangakatana",
        "source_id": "series-1",
        "title": "Reader Test",
        "cover_url": "https://example.test/cover.jpg",
    }
    chapter = {
        "source": "mangakatana",
        "source_id": "chapter-7",
        "chapter": "7",
        "title": "A Better Page",
    }

    first = store.record_read("reader", series, chapter, page_index=1)
    latest = store.record_read("reader", series, chapter, page_index=8)

    assert latest["id"] == first["id"]
    assert latest["page_index"] == 8
    with store._conn() as connection:
        count = connection.execute(
            "SELECT COUNT(*) FROM manga_read_history WHERE owner=? AND chapter_source_id=?",
            ("reader", "chapter-7"),
        ).fetchone()[0]
    assert count == 1

    next_chapter = {**chapter, "source_id": "chapter-8", "chapter": "8"}
    store.record_read("reader", series, next_chapter, page_index=0)
    assert store.read_history("reader")[0]["chapter_source_id"] == "chapter-8"

    report = store.create_reader_report("reader", {
        "source": "mangakatana",
        "series_source_id": "series-1",
        "chapter_source_id": "chapter-8",
        "series_title": "Reader Test",
        "chapter": "8",
        "page_index": 3,
        "issue_type": "missing_page",
        "detail": "The fourth page is missing.",
        "diagnostics": {"layout": "double", "offline": False},
    })
    assert report["status"] == "open"
    assert store.list_reader_reports("reader")[0]["issue_type"] == "missing_page"


def test_immersive_reader_keeps_downloaded_chapter_path_and_controls():
    html = (ROOT / "frontend" / "index.html").read_text()
    cinema_js = (ROOT / "frontend" / "js" / "views" / "manga-cinema.js").read_text()
    base_js = (ROOT / "frontend" / "js" / "views" / "manga.js").read_text()
    css = (ROOT / "frontend" / "css" / "app.css").read_text()

    assert "mangaImmersiveReader" in html
    assert ":class=\"['is-' + readerLayoutMode()" not in html
    assert all(label in html for label in ("Single", "Double", "Long strip", "Available offline", "Fit both", "No limit"))
    assert "saveOfflineChapter(readerChapter)" in html
    assert "filteredCinemaReaderChapters()" in html
    assert "toggleCinemaReaderFullscreen()" in html
    assert "Pages and bookmarks" in html
    assert "Left/right swiping" in html
    assert "toggleReaderHeaderSticky()" in html
    assert "PiMediaOffline?.getMangaChapter" in cinema_js
    assert "baseOpenOfflineRecord.call(this, record, opts)" in cinema_js
    assert "PiMediaOffline?.mediaObjectUrl" in base_js
    assert "hl_manga_reader_page:" in base_js
    assert "hl_manga_reader_bookmarks:" in cinema_js
    assert "this.readerSwipeEnabled && Math.abs(dx) > 48" in cinema_js
    assert "readerMode === 'paged' ? 'Previous page' : 'Previous chapter'" in html
    assert "this.toggleReaderHeader()" in cinema_js
    assert "this.toggleReaderMenu()" in cinema_js
    assert "shareCinemaReader" in cinema_js
    assert "submitCinemaReaderReport" in cinema_js
    assert "mangaReaderReport" in (ROOT / "frontend" / "js" / "api.js").read_text()
    assert "Report an issue" in html
    assert ".mangaImmersiveSpread.is-double" in css
    assert "width: min(var(--manga-page-current-max" in css
    assert "width: min(var(--manga-spread-current-max" in css
    assert "--manga-spread-current-max:${spreadMax}px" in cinema_js
    assert "hl_manga_reader_scale:${this.readerDeviceBucket()}" in base_js
    assert "restoreSeriesReaderScale(chapter)" in cinema_js
    assert "bindReaderDeviceScale()" in cinema_js
    assert "Saved for this manga on" in html
    assert "@media (max-width: 760px)" in css


def test_paged_reader_turns_pages_before_chapters():
    cinema_js = (ROOT / "frontend" / "js" / "views" / "manga-cinema.js").read_text()
    html = (ROOT / "frontend" / "index.html").read_text()

    assert "turnReaderSide('left')" in html
    assert "turnReaderSide('right')" in html
    assert "return forward ? this.nextCinemaReaderPage() : this.prevCinemaReaderPage()" in cinema_js
    assert "if (next < this.readerPages.length) this.setCinemaReaderPage(next)" in cinema_js
    assert "else this.readAdjacent(1)" in cinema_js


def test_torrent_desktop_hero_dropdown_can_escape_its_card():
    html = (ROOT / "frontend" / "index.html").read_text()
    css = (ROOT / "frontend" / "css" / "app.css").read_text()

    assert "{'dropdown-open': torrentSeedSearchOwner==='desktop-hero' && torrentSeedOpen}" in html
    assert ".torrentDesktopV3Hero.dropdown-open { z-index:30; overflow:visible; }" in css
