from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_desktop_torrents_mock_has_the_new_app_shell_and_plain_language_flow():
    mock = (ROOT / "mockups/pimedia-torrents-desktop-flow-redesign.html").read_text()
    assert "PiMedia · Torrents desktop redesign" in mock
    assert "Choose seasons or episodes" in mock
    assert "Best automatic match" in mock
    assert "Let me choose the source" in mock
    assert "Downloads and imports" in mock
    assert "Go somewhere else" in mock
    assert 'id="resultsSearch"' in mock
    assert "grid-template-columns:39px minmax(0,1fr) auto" in mock
    assert ".transfer .pill{align-self:center" in mock
    assert 'id="tvForYou"' in mock and 'id="moviesForYou"' in mock and 'id="animeForYou"' in mock
    assert "Jellyfin watch history and PiMedia downloads" in mock


def test_music_has_separate_transfer_navigation_and_playback_queue_actions():
    html = (ROOT / "frontend/index.html").read_text()
    view = (ROOT / "frontend/js/views/music-cinema.js").read_text()
    player = (ROOT / "frontend/js/app.js").read_text()
    assert "<span>Transfers</span>" in html
    assert "Play next" in html and "Add to queue" in html and "Add to playlist" in html
    assert "@contextmenu.prevent=\"openSongMenu" in html
    assert "songMenuHoldStart" in view and "songMenuAddPlaylist" in view
    assert "enqueue(item, position = 'end')" in player
    assert "upcoming()" in player and "clearUpcoming()" in player


def test_reader_progress_is_per_user_per_book_and_restored_for_both_epub_engines():
    books = (ROOT / "frontend/js/views/books.js").read_text()
    assert "hl_book_reader_progress_v1:${user}:${identity}" in books
    assert "location?.start?.cfi" in books
    assert "display(this.loadBookReaderProgress()?.cfi" in books
    assert "scrollRatio: Number(saved?.scrollRatio || 0)" in books
    assert "this.saveBookReaderProgress();" in books


def test_workout_uses_fragment_sso_and_tailscale_compatible_listener():
    app = (ROOT / "frontend/js/app.js").read_text()
    workout_app = (ROOT / "ops/workout/workout-frontend/src/App.jsx").read_text()
    workout_api = (ROOT / "ops/workout/workout-backend/index.js").read_text()
    caddy = (ROOT / "ops/workout/lan/Caddyfile").read_text()
    assert "#pimedia_token=${encodeURIComponent(token)}" in app
    assert "window.history.replaceState" in workout_app
    assert "api.piMediaToken(piMediaToken)" in workout_app
    assert "app.post('/auth/pimedia-token'" in workout_api
    assert "authenticatePiMediaToken" in workout_api
    assert "\n:8445 {" in caddy
