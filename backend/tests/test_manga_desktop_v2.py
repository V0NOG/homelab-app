from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_manga_desktop_workspace_matches_shared_books_shell():
    html = (ROOT / "frontend" / "index.html").read_text()

    assert "mangaDesktopV2 mangaDesktopReaderShell" in html
    assert 'class="mangaDesktopV2Brand"' in html
    assert 'class="mangaDesktopV2Top"' in html
    assert "PiMedia · Manga" in html
    assert "mangaDesktopV2GlobalSearch" in html
    assert "mangaDesktopV2Overlay" in html
    assert "mangaDesktopLibraryCards" in html
    assert "mangaDesktopLibraryInspectorCover" in html
    assert "$store.app.openSettingsSection('manga')" in html
    assert "mangaDesktopHeroVisual" in html
    assert "mangaDesktopContinueStrip" in html
    assert "mangaDesktopFreshShelf" in html
    assert "mangaDesktopTopSearchOpen" in html


def test_updates_and_offline_select_in_their_origin_workspace():
    html = (ROOT / "frontend" / "index.html").read_text()
    script = (ROOT / "frontend" / "js" / "views" / "manga-cinema.js").read_text()

    assert "section==='updates'" in html
    assert "openMangaDesktopItem(item,'updates')" in html
    assert "openMangaDesktopOfflineGroup(group)" in html
    assert "mangaDesktopItemSelected(item,'updates')" in html
    assert "mangaDesktopSelectionContext = context" in script
    assert "{ keepSection: true }" in script
    assert "if (!options.keepSection) this.setSection('detail')" in script
    assert "this.setSection('offline')" in script
    assert "next === 'offline' && previous !== 'offline'" in script


def test_desktop_reader_markup_remains_the_existing_reader():
    html = (ROOT / "frontend" / "index.html").read_text()

    assert 'class="mangaReaderCinemaView"' in html
    assert 'class="mangaImmersiveReader is-redesigned"' in html
    assert "readerShellStyle()" in html


def test_mock_keeps_updates_and_offline_in_place():
    mock = (ROOT / "mockups" / "pimedia-manga-desktop-flow-redesign.html").read_text()

    assert 'class="contextShell panel"' in mock
    assert "if(context==='updates'||context==='offline'){render();return}" in mock
    assert "go('library')" in mock


def test_desktop_context_chapter_lists_use_readable_text_and_icon_sizes():
    css = (ROOT / "frontend" / "css" / "app.css").read_text()

    assert ".mangaDesktopInspectorChapters > article strong { font-size:11px" in css
    assert ".mangaDesktopInspectorChapters > article small { margin-top:4px; color:#8e99a8; font-size:9px" in css
    assert ".mangaDesktopInspectorChapters svg { width:18px!important; height:18px!important; }" in css


def test_switcher_closes_and_recommendations_do_not_wait_for_library():
    script = (ROOT / "frontend" / "js" / "views" / "manga-cinema.js").read_text()
    html = (ROOT / "frontend" / "index.html").read_text()

    assert "this.mangaDesktopAppSwitcherOpen = false" in script
    assert '<button class="active" type="button" @click="mangaMobileVisitApp(\'manga_cinema\')">' in html
    assert "this.loadRecommendations();\n        Promise.allSettled([this.loadSources(), this.loadLibrary()]);" in script
    assert "const fastPriority = ['asurascans', 'mgeko', 'mangakatana']" in script
