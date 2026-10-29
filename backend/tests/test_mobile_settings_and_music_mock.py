from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_mobile_settings_fill_the_installed_pwa_viewport():
    css = (ROOT / "frontend/css/app.css").read_text()
    html = (ROOT / "frontend/index.html").read_text()
    sw = (ROOT / "frontend/sw.js").read_text()

    assert "position: fixed; inset: 0" in css
    assert "height: auto; min-height: 0; max-height: none" in css
    assert "min-height: calc(100dvh - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px) - 104px)" in css
    assert 'app.css?v=441' in html
    assert "PIMEDIA_ASSET_VERSION = '446'" in html
    assert "pimedia-shell-v446" in sw


def test_home_mobile_mock_exposes_search_media_modes_queue_and_app_switcher():
    mock = (ROOT / "mockups/pimedia-home-mobile-flow-redesign.html").read_text()

    for marker in (
        "function home()",
        "function subpage()",
        "function queue()",
        "function runSearch()",
        "function openItem(i)",
        "function openApps()",
    ):
        assert marker in mock
    for label in ("Home", "Watch", "Read", "Listen", "Queue"):
        assert f"'{label}'" in mock
    assert "Search all of PiMedia" in mock
    assert "Pick up where you left off" in mock
    assert "Server pulse" in mock
    assert "grid-template-columns:repeat(5,minmax(0,1fr))" in mock


def test_home_mobile_mock_is_implemented_as_a_real_mobile_only_shell():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    js = (ROOT / "frontend/js/views/activity.js").read_text()

    assert "'home-mobile-shell-active':" in html
    assert 'class="homeMobileV2"' in html
    assert 'class="homeCinemaShell"' in html
    assert 'data-home-mobile-search' in html
    for label in ("Pick up where you left off", "Ready when you are", "Server pulse", "Go somewhere else"):
        assert label in html
    for method in (
        "homeMobileSetMode(mode)",
        "homeMobileHeroItem()",
        "homeMobileRecommendations(limit = 8)",
        "homeMobileVisitApp(tab)",
    ):
        assert method in js
    assert ".homePageWrap .homeMobileV2 { display: none; }" in css
    assert "body.home-mobile-shell-active .homeCinemaShell { display: none !important; }" in css
    assert "@media (max-width: 760px)" in css
    assert 'app.css?v=441' in html
    assert 'activity.js?v=446' in html
    assert "data.items || data.recommendations || data.results" in js
    assert "API.naviCoverUrl(item.album.id)" in js
    assert "--home-cover-image:${layers}" in js


def test_home_offline_files_desktop_redesigns_and_workout_return_are_functional():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    activity = (ROOT / "frontend/js/views/activity.js").read_text()
    workout = (ROOT / "ops/workout/workout-frontend/src/App.jsx").read_text()

    for marker in (
        'class="homeDesktopV2"',
        'class="homeDesktopV2Switcher"',
        "homeDesktopSetSection('for-you')",
        "homeDesktopSetSection('activity')",
        'class="utilityDesktopV2Side"',
        'PIMEDIA / OFFLINE',
        'PIMEDIA / FILES',
        'class="offlineDesktopV3Content"',
        'class="filesDesktopV3Content"',
        'Available without PiMedia',
        'Recent offline files',
        "mobileVisitApp('files')",
        "mobileVisitApp('offline')",
    ):
        assert marker in html
    for method in (
        "homeDesktopSetSection(section)",
        "homeDesktopVisitApp(tab)",
        "homeDesktopApps()",
        "homeDesktopHeroItem()",
        "coverStyle(item)",
    ):
        assert method in activity
    assert ".homePageWrap .homeCinemaShell { display:none !important; }" in css
    assert "background-image:var(--home-cover-image" in css
    assert ".utilityV3MediaGrid" in css
    assert ".filesV3Rows.grid" in css
    assert "desktopOfflineArtwork(item = {}, kind = '')" in (ROOT / "frontend/js/views/offline-page.js").read_text()
    assert "desktopFileRows()" in (ROOT / "frontend/js/views/files.js").read_text()
    assert ".utilityDesktopV2Side,.utilityDesktopV2Top,.utilityDesktopV2Switcher { display:none; }" in css
    assert 'className="octa-back-pimedia"' in workout
    assert 'className="octa-mobile-back-pimedia"' in workout
    assert "piMediaUrl('activity')" in workout


def test_settings_mobile_mock_covers_every_real_destination_and_workout_sync():
    mock = (ROOT / "mockups/pimedia-settings-mobile-flow-redesign.html").read_text()

    for destination in (
        "health",
        "storage",
        "library",
        "manga",
        "navidrome",
        "ereaders",
        "users",
        "admin",
        "updates",
        "help",
        "account",
    ):
        assert f"{destination}:" in mock
    assert "height:62px" in mock
    assert "function openDetail(id)" in mock
    assert "function openApps()" in mock
    assert "function openAddUser()" in mock
    assert "function syncWorkout(btn)" in mock
    assert "Workout uses central PiMedia authentication" in mock


def test_music_mobile_mock_exposes_all_reviewable_screens_and_centered_icons():
    mock = (ROOT / "mockups/pimedia-music-mobile-flow-redesign.html").read_text()

    assert "['search','search','Search']" in mock
    assert "grid-template-columns:repeat(5,1fr)" in mock
    assert 'aria-label="Run music search"' in mock
    assert ".search button{display:grid;place-items:center" in mock
    assert ".topActions{display:flex;align-items:center;justify-content:center" in mock
    assert ".appIcon{width:32px;height:32px;display:grid;place-items:center" in mock
    assert ".rail{margin:0;padding-left:0;padding-right:0}" in mock
    for marker in (
        "function searchPage()",
        "function openCollection(kind,i)",
        "function openQueueDetail()",
        "function openTrack(i)",
        "function openNowPlaying()",
        "function openSources(i)",
        "function openApps()",
    ):
        assert marker in mock


def test_music_mobile_mock_is_implemented_without_replacing_desktop_music():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    js = (ROOT / "frontend/js/views/music-cinema.js").read_text()

    assert "music-mobile-shell-active" in html
    assert 'class="musicMobileV2"' in html
    assert 'class="musicMobileV2Nav"' in html
    assert html.count("<span>Discover</span>") >= 1
    assert html.count("<span>Search</span>") >= 1
    assert html.count("<span>Library</span>") >= 1
    assert html.count("<span>Queue</span>") >= 1
    assert html.count("<span>Repair</span>") >= 1
    assert "pimedia:music-player-open" in html
    assert "Go somewhere else" in html
    assert 'class="musicMobileV2Typeahead"' in html
    assert 'class="musicDesktopV2Typeahead"' in html
    assert '@focus="focusSearch()"' in html
    assert 'class="musicMobileV2LibrarySearch"' in html
    assert 'class="musicMobileV2LibrarySentinel"' in html
    assert 'class="musicMobileV2PlayerQueue"' in html
    assert 'class="musicMobileV2PlaylistPrivacy"' in html
    assert '$store.app.openSettingsOverlay()' in html
    assert "$store.previewPlayer.artStyle()" in html
    assert 'class="torrentCinemaShell torrentShell"' in html
    assert ".musicCinemaPage .musicMobileV2 { display: none; }" in css
    assert "@media (max-width: 760px)" in css
    assert ".musicCinemaPage .torrentCinemaFrame > .torrentCinemaShell { display: none !important; }" in css
    assert "padding: 0 17px calc(86px + env(safe-area-inset-bottom,0px))" in css
    assert "padding: calc(10px + env(safe-area-inset-top,0px)) 17px 11px" in css
    assert "height: 40px; min-height: 40px" in css
    assert '<path d="m15 18-6-6 6-6"/>' in html
    for marker in (
        "mobileOpenSearch",
        "mobileSubmitSearch",
        "mobileLibraryCollections",
        "mobileOpenQueueItem",
        "mobileOpenRepair",
        "mobileOpenSources",
        "mobileImportSource",
        "previewSource",
        "warmSourcePreview",
        "mobilePlayerRecommendations",
        "musicListeningProfile",
        "openCurrentPlaylistPicker",
        "addCurrentPlayerTrackToPlaylist",
        "observeMobileLibrarySentinel",
    ):
        assert marker in js
    assert "reusableAudio" in (ROOT / "frontend/js/app.js").read_text()
    assert "recommendationPreviewTarget(item)" in js
    assert 'class="musicMobileV2Seek" :class="{scrubbing:' in html
    assert "mobilePlaylistPickerOpen" in html


def test_mobile_files_actions_and_desktop_manga_width_controls_are_discoverable():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    files_js = (ROOT / "frontend/js/views/files.js").read_text()
    manga_js = (ROOT / "frontend/js/views/manga-cinema.js").read_text()

    assert 'class="pmMobileFolderBack"' in html
    assert "mobileHoldStart(item,$event)" in html
    assert "Hold a file or folder for more actions." in html
    assert "pmFilesMobileNav" in html
    assert "this.openFileSheet(item)" in files_js
    assert "mobileGoBack()" in files_js
    assert 'aria-label="Manga page image width"' in html
    assert "Drag left for a narrower centred page" in html
    assert "readerPageWidthLabel()" in manga_js
    assert "padding: 86px max(84px, env(safe-area-inset-right)) 70px max(84px, env(safe-area-inset-left))" in css


def test_mobile_music_prioritises_selected_playback():
    html = (ROOT / "frontend/index.html").read_text()
    app_js = (ROOT / "frontend/js/app.js").read_text()
    music_js = (ROOT / "frontend/js/views/music-cinema.js").read_text()

    assert "Range: 'bytes=0-16383'" in app_js
    assert "priority: item?.streamUrl ? 'high' : 'auto'" in app_js
    assert "new Promise(resolve => window.setTimeout(() => resolve(false), 1800))" not in music_js
    assert "player?.warm?.(target);\n      player?.play(target" in music_js
    assert "fallbackStreamUrl" in app_js
    assert "Song took too long to load" in app_js
    assert '@loadedmetadata="$store.previewPlayer.onMetadata($event)"' in html
    assert '@error="$store.previewPlayer.onError($event)"' in html
    assert "this.hydrateArtwork(this.libraryItems.slice(0, 60))" not in music_js
    assert "this.libraryItems.slice(0, 6).forEach" not in music_js
    assert "this.queueArtworkResolution(item);\n      return url" not in music_js
    assert "const navId = isNavidrome ?" in music_js
    assert "[...(this.libraryItems || []), ...this.recommendationItems()]" in music_js


def test_service_worker_leaves_cross_origin_artwork_to_the_browser():
    # A worker fetch() of image.tmdb.org is blocked by connect-src and broke every poster.
    sw = (Path(__file__).resolve().parents[2] / "frontend" / "sw.js").read_text()
    assert "if (url.origin === self.location.origin && isArtworkRequest(request, url))" in sw
